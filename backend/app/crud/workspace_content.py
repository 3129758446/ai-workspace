from collections.abc import Collection, Sequence
from uuid import uuid4

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..ai_core.rag import pdf_passages
from ..models.conversation import Conversation
from ..models.workspace_content import WorkspaceContent
from ..models.workspace_document import WorkspaceDocument
from ..schemas.workspace_content import ContentKind, ContentRequest, ContentUpdate
from .conversations import now_ms
from .document_chunks import document_source


class SourceNotFound(LookupError):
    pass

# 获取工作区文档
async def _workspace_documents(
    db: AsyncSession, workspace_id: str, document_ids: Collection[str], *, lock: bool = False,
) -> dict:
    # 批量读取当前空间中来源引用对应的资料记录。
    if not document_ids:
        return {}
    statement = select(
        WorkspaceDocument.id, WorkspaceDocument.name, WorkspaceDocument.content_hash, WorkspaceDocument.status,
    ).where(
        WorkspaceDocument.workspace_id == workspace_id,
        WorkspaceDocument.id.in_(document_ids),
    )
    if lock:
        statement = statement.order_by(WorkspaceDocument.id).with_for_update(read=True)
    return {row.id: row for row in await db.execute(statement)}

# 获取会话范围
async def _scoped_conversations(
    db: AsyncSession, workspace_id: str, conversation_ids: Collection[str], *, lock: bool = False,
) -> set[str]:
    # 查询当前空间内仍存在的来源会话标识。
    if not conversation_ids:
        return set()
    statement = select(Conversation.id).where(
        Conversation.workspace_id == workspace_id, Conversation.id.in_(conversation_ids),
    )
    if lock:
        statement = statement.with_for_update(read=True, key_share=True)
    return set(await db.scalars(statement))

# 创建内容
async def create_content(db: AsyncSession, workspace_id: str, payload: ContentRequest) -> WorkspaceContent:
    # 创建笔记或成果，并核对及保存来源快照。
    # 来源必须属于当前空间。文件已删除时仍保存历史出处，供用户查看旧成果。
    if payload.conversationId is not None and not await _scoped_conversations(
        db, workspace_id, [payload.conversationId], lock=True,
    ):
        raise SourceNotFound("找不到来源会话。")

    source_ids = {source.documentId for source in payload.sources}
    documents = await _workspace_documents(db, workspace_id, source_ids, lock=True)
    if source_ids != documents.keys():
        raise SourceNotFound("找不到来源文档。")
    sources = [
        {
            "documentId": source.documentId,
            "name": documents[source.documentId].name if documents[source.documentId].status == "ready"
            else source.name or "已删除文档",
            "chunk": source.chunk,
            "contentHash": documents[source.documentId].content_hash,
        }
        for source in payload.sources
    ]
    # For live PDFs derive the physical page and excerpt from the same version used by retrieval.
    pdf_sources = {}
    for request, saved in zip(payload.sources, sources, strict=True):
        if request.page is None or request.version is None:
            continue
        row = await db.get(WorkspaceDocument, (workspace_id, request.documentId))
        if row.status == "deleted":
            saved.update(page=request.page, excerpt=request.excerpt or "", contentHash=request.version)
            continue
        if row.status != "ready" or row.content_hash != request.version or "pdf" not in row.content:
            raise SourceNotFound("找不到 PDF 来源版本。")
        if row.id not in pdf_sources:
            pdf_sources[row.id] = pdf_passages(document_source(row))
        passages = pdf_sources[row.id]
        if not 1 <= request.chunk <= len(passages) or passages[request.chunk - 1].page != request.page:
            raise SourceNotFound("找不到 PDF 引用页。")
        excerpt = " ".join(passages[request.chunk - 1].text.split())[:160]
        saved.update(page=request.page, excerpt=excerpt)
    now = now_ms()
    content = WorkspaceContent(
        workspace_id=workspace_id, id=str(uuid4()), kind=payload.kind, title=payload.title, body=payload.body,
        conversation_id=payload.conversationId, message_id=payload.messageId, sources=sources,
        created_at=now, updated_at=now,
    )
    db.add(content)
    return content

# 列出内容
async def list_contents(
    db: AsyncSession, workspace_id: str, kind: ContentKind | None,
) -> Sequence[WorkspaceContent]:
    # 按工作空间和可选类型查询内容列表。
    statement = select(WorkspaceContent).where(WorkspaceContent.workspace_id == workspace_id)
    if kind is not None:
        statement = statement.where(WorkspaceContent.kind == kind)
    return (await db.scalars(statement.order_by(WorkspaceContent.updated_at.desc(), WorkspaceContent.id))).all()

# 获取内容
async def load_notes(db: AsyncSession, workspace_id: str, note_ids: Sequence[str]) -> list[WorkspaceContent]:
    # 按请求顺序加载当前空间内选中的笔记。
    if not note_ids:
        return []
    rows = await db.scalars(select(WorkspaceContent).where(
        WorkspaceContent.workspace_id == workspace_id, WorkspaceContent.kind == "note",
        WorkspaceContent.id.in_(note_ids),
    ))
    notes = {row.id: row for row in rows}
    return [notes[note_id] for note_id in dict.fromkeys(note_ids) if note_id in notes]


async def update_content(
    db: AsyncSession, workspace_id: str, content_id: str, payload: ContentUpdate,
) -> WorkspaceContent | None:
    # 更新当前空间内指定内容的标题或正文。
    return await db.scalar(update(WorkspaceContent).where(
        WorkspaceContent.workspace_id == workspace_id, WorkspaceContent.id == content_id,
    ).values(**payload.model_dump(exclude_unset=True), updated_at=now_ms()).returning(WorkspaceContent))

# 删除内容
async def delete_content(db: AsyncSession, workspace_id: str, content_id: str) -> bool:
    # 删除当前空间内指定的笔记或成果。
    statement = delete(WorkspaceContent).where(
        WorkspaceContent.workspace_id == workspace_id, WorkspaceContent.id == content_id,
    ).returning(WorkspaceContent.id)
    return await db.scalar(statement) is not None

# 获取内容视图
async def content_views(db: AsyncSession, workspace_id: str, rows: Sequence[WorkspaceContent]) -> list[dict]:
    # 为内容记录组装响应，并计算原会话和资料的可用性。
    # 以文件状态和内容摘要判断原引用是否可打开，成果正文独立保留。
    documents = await _workspace_documents(db, workspace_id, {
        source["documentId"] for row in rows for source in row.sources
    })
    conversations = await _scoped_conversations(db, workspace_id, {
        row.conversation_id for row in rows if row.conversation_id is not None
    })

    def source_view(source: dict) -> dict:
        # 为单条资料来源计算可用性并生成响应字段。
        document = documents.get(source["documentId"])
        return {
            "documentId": source["documentId"], "name": source["name"], "chunk": source["chunk"],
            "available": document is not None and document.status == "ready"
            and document.content_hash == source["contentHash"],
            **({"page": source["page"], "version": source["contentHash"], "excerpt": source["excerpt"]}
               if "page" in source else {}),
        }

    return [
        {
            "id": row.id, "kind": row.kind, "title": row.title, "body": row.body,
            "conversationId": row.conversation_id, "conversationAvailable": row.conversation_id in conversations,
            "messageId": row.message_id, "sources": [source_view(source) for source in row.sources],
            "createdAt": row.created_at, "updatedAt": row.updated_at,
        }
        for row in rows
    ]
