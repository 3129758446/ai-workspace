import re
from dataclasses import replace

from sqlalchemy import delete, insert, select, text, tuple_
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ..ai_core.rag import Passage, SourceDocument, clean_text, document_index_version, pdf_passages, split_with_offsets
from ..models.workspace_document import WorkspaceDocument
from ..models.workspace_document_chunk import WorkspaceDocumentChunk

# 索引向量
def document_source(row: WorkspaceDocument) -> SourceDocument:
    # 将数据库中的空间资料转换为检索层使用的文档对象。
    payload = row.content
    source = payload if isinstance(payload, str) else ""
    if isinstance(payload, dict):
        if "pdf" in payload:
            pages = tuple(payload.get("pages", ()))
            return SourceDocument(row.id, clean_text(row.name)[:250], "\n\n".join(pages).strip(),
                                  pages, row.content_hash, payload["pdf"]["version"])
        source = next((value for key in ("text", "content", "summary")
                       if isinstance(value := payload.get(key), str) and value.strip()), "")
    return SourceDocument(row.id, clean_text(row.name)[:250], clean_text(source))

# 数据库索引仓库
class PgDocumentRepository:
    def __init__(self, sessions: async_sessionmaker[AsyncSession], embedding_model: str):
        # 保存异步会话工厂和计算索引版本所用的向量模型。
        self.sessions = sessions
        self.embedding_model = embedding_model

    # 读取当前工作空间内的索引文档，按创建时间排序，排除正文为空的文档。
    async def load(self, workspace_id: str, document_ids: tuple[str, ...] | None) -> list[SourceDocument]:
        # 从当前空间读取可用于检索的已就绪资料。
        query = select(WorkspaceDocument).where(
            WorkspaceDocument.workspace_id == workspace_id, WorkspaceDocument.status == "ready",
        ).order_by(
            WorkspaceDocument.created_at, WorkspaceDocument.id,
        )
        if document_ids is not None:
            query = query.where(WorkspaceDocument.id.in_(document_ids))
        async with self.sessions() as db:
            sources = [document_source(row) for row in await db.scalars(query)]
        return [source for source in sources if source.text]

    # 索引仓库可用
    async def available(self) -> bool:
        # 检查空间向量片段表是否已经建立。
        async with self.sessions() as db:
            return bool(await db.scalar(text("SELECT to_regclass('workspace_document_chunks') IS NOT NULL")))

    # 索引版本一致
    async def indexed(self, workspace_id: str, document_id: str, version: str) -> bool:
        # 查询指定资料是否已有匹配版本的向量索引。
        async with self.sessions() as db:
            stored = await db.scalar(select(WorkspaceDocumentChunk.version).where(
                WorkspaceDocumentChunk.workspace_id == workspace_id,
                WorkspaceDocumentChunk.document_id == document_id,
                WorkspaceDocumentChunk.position == 0,
            ))
        return stored == version

    # 索引仓库写入
    async def store(self, workspace_id: str, document: SourceDocument, version: str,
                    chunks: list[str], vectors: list[list[float]]) -> bool:
        """在同一事务内替换整份索引，写入前重新核对文档正文。"""
        async with self.sessions.begin() as db:
            current = await db.get(WorkspaceDocument, (workspace_id, document.id), with_for_update=True)
            if (current is None or current.status != "ready"
                    or document_index_version(self.embedding_model, document_source(current)) != version):
                return False
            await db.execute(delete(WorkspaceDocumentChunk).where(
                WorkspaceDocumentChunk.workspace_id == workspace_id,
                WorkspaceDocumentChunk.document_id == document.id,
            ))
            locations = pdf_passages(document) if document.pages else None
            await db.execute(insert(WorkspaceDocumentChunk), [
                {"workspace_id": workspace_id, "document_id": document.id, "position": position,
                 "version": version, "text": content, "embedding": vector,
                 "page": locations[position].page if locations is not None else None,
                 "text_offset": locations[position].offset if locations is not None else None}
                for position, (content, vector) in enumerate(zip(chunks, vectors, strict=True))
            ])
        return True

    # 索引仓库搜索
    async def search(self, workspace_id: str, versions: dict[str, str],
                     query: list[float], limit: int, *, identifier: str | None = None) -> list[Passage]:
        """从当前空间和有效索引版本中召回，可先限定完整编号再按余弦距离排序。"""
        async with self.sessions.begin() as db:
            # 读锁持有到检索结束，排除生成向量期间被修改或删除的文档。
            current = await db.scalars(select(WorkspaceDocument).where(
                WorkspaceDocument.workspace_id == workspace_id, WorkspaceDocument.id.in_(versions),
                WorkspaceDocument.status == "ready",
            ).with_for_update(read=True))
            # 用工作空间、文件和内容版本三项约束召回。同一文件的过期向量不能形成引用。
            live_versions = []
            live_sources = {}
            for row in current:
                source = document_source(row)
                if source.text and document_index_version(self.embedding_model, source) == versions[row.id]:
                    live_versions.append((row.id, versions[row.id]))
                    if identifier is not None:
                        live_sources[row.id] = source
            distance = WorkspaceDocumentChunk.embedding.cosine_distance(query).label("distance")
            statement = select(
                WorkspaceDocumentChunk.document_id, WorkspaceDocumentChunk.position, WorkspaceDocumentChunk.text, distance,
                WorkspaceDocumentChunk.page, WorkspaceDocumentChunk.text_offset,
            ).where(
                WorkspaceDocumentChunk.workspace_id == workspace_id,
                tuple_(WorkspaceDocumentChunk.document_id, WorkspaceDocumentChunk.version).in_(live_versions),
            ).order_by(distance, WorkspaceDocumentChunk.document_id, WorkspaceDocumentChunk.position)
            if identifier is None or limit == 0:
                rows = await db.execute(statement.limit(limit))
                return [Passage(*row) for row in rows]

            pattern = rf"(?<![A-Za-z0-9_-]){re.escape(identifier)}(?![A-Za-z0-9_-])"
            matcher = re.compile(pattern, re.IGNORECASE | re.ASCII)
            locations: dict[str, list[tuple[str, int]]] = {}
            matches = []
            # SQL 先筛选片段，再在原文中核验边界。不能用片段的结束位置充当编号边界。
            rows = await db.stream(statement.where(WorkspaceDocumentChunk.text.bool_op("~*")(pattern)))
            try:
                async for row in rows.yield_per(32):
                    passage = Passage(*row)
                    if passage.document_id not in locations:
                        source = live_sources[passage.document_id]
                        locations[passage.document_id] = [
                            (original, offset) for original in source.pages or (source.text,)
                            for offset, _ in split_with_offsets(original)
                        ]
                    chunks = locations[passage.document_id]
                    if not 0 <= passage.position < len(chunks):
                        continue
                    original, offset = chunks[passage.position]
                    end = offset + len(passage.text)
                    hit = matcher.search(original, offset, end + 1)
                    if original.startswith(passage.text, offset) and hit is not None and hit.end() <= end:
                        span = (hit.start() - offset, hit.end() - offset)
                        matches.append(replace(passage, identifier_spans=(span,)))
                        if len(matches) == limit:
                            break
            finally:
                await rows.close()
            return matches
