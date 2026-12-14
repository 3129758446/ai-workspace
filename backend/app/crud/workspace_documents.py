from collections.abc import Sequence
from hashlib import sha256

from sqlalchemy import JSON, and_, delete, func, select, type_coerce, update
from sqlalchemy.dialects.postgresql import aggregate_order_by, insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..models.conversation import Conversation
from ..models.workspace_document import ConversationDocument, WorkspaceDocument
from ..models.workspace_document_chunk import WorkspaceDocumentChunk
from ..schemas.document import DocumentUpload


class DocumentConflict(ValueError):
    pass


class DocumentNotFound(LookupError):
    pass

# 辅助函数
def _metadata(row) -> dict:
    # 将空间资料记录转换为列表所需的元数据。
    return {"id": row.id, "name": row.name, "size": row.size, "type": row.type, "createdAt": row.created_at}

# 文档列表
async def list_documents(db: AsyncSession, workspace_id: str) -> list[dict]:
    # 查询当前工作空间内可见的资料列表。
    rows = await db.execute(
        select(
            WorkspaceDocument.id, WorkspaceDocument.name, WorkspaceDocument.size,
            WorkspaceDocument.type, WorkspaceDocument.created_at, WorkspaceDocument.status,
            WorkspaceDocument.content["pdf"].label("pdf"),
        )
        .where(WorkspaceDocument.workspace_id == workspace_id, WorkspaceDocument.status != "deleted")
        .order_by(WorkspaceDocument.created_at.desc(), WorkspaceDocument.id),
    )
    return [{**_metadata(row), **({"status": row.status, "pageCount": row.pdf.get("pageCount"),
                                  "error": row.pdf.get("error")} if row.pdf else {})} for row in rows]

# 获取文档
async def get_document(db: AsyncSession, workspace_id: str, document_id: str) -> dict | None:
    # 按空间和资料 ID 查询未删除的资料详情。
    row = await db.get(WorkspaceDocument, (workspace_id, document_id))
    if row is None or row.status != "ready" or "text" not in row.content:
        return None
    return {**_metadata(row), "text": row.content["text"]}

# 合并文档
async def merge_documents(db: AsyncSession, workspace_id: str, files: list[DocumentUpload]) -> list[dict]:
    # 合并上传的文本资料，处理重复提交和内容冲突。
    # 相同内容可以安全重试。固定写入和加锁的顺序，避免并发批量上传互相等待。
    if not files:
        return []
    incoming = {file.id: file.model_dump() for file in files}
    rows = [
        {
            "workspace_id": workspace_id, "id": file.id, "name": file.name, "size": file.size, "type": file.type,
            "created_at": file.createdAt, "content_hash": sha256(file.text.encode("utf-8", "surrogatepass")).hexdigest(),
            "status": "ready", "content": incoming[file.id],
        }
        # 用资料 ID 作为排序键，固定同批资料的写入顺序。
        for file in sorted(files, key=lambda file: file.id)
    ]
    await db.execute(insert(WorkspaceDocument).on_conflict_do_nothing(
        index_elements=[WorkspaceDocument.workspace_id, WorkspaceDocument.id],
    ), rows)
    stored = {
        row.id: row for row in await db.scalars(select(WorkspaceDocument)
            .where(WorkspaceDocument.workspace_id == workspace_id, WorkspaceDocument.id.in_(incoming))
            .order_by(WorkspaceDocument.id)
            .with_for_update(read=True, key_share=True))
    }
    if any(identifier not in stored or stored[identifier].status != "ready" or stored[identifier].content != file
           for identifier, file in incoming.items()):
        raise DocumentConflict("Document ID is already in use")
    return [_metadata(stored[identifier]) for identifier in incoming]

# 替换会话内文档
async def delete_document(db: AsyncSession, workspace_id: str, document_id: str) -> bool:
    # 标记删除空间资料，并移除其会话关联和向量片段。
    # Retain the identifier so retries cannot make old citations point to a replacement file.
    current = await db.get(WorkspaceDocument, (workspace_id, document_id), with_for_update=True)
    if current is None or current.status == "deleted":
        return False
    await db.execute(update(WorkspaceDocument).where(
        WorkspaceDocument.workspace_id == workspace_id, WorkspaceDocument.id == document_id,
    ).values(status="deleted", name="", size=0, type="", content_hash="",
             content={"pdfCleanupAt": 0} if "pdf" in current.content else {}))
    await db.execute(delete(ConversationDocument).where(
        ConversationDocument.workspace_id == workspace_id, ConversationDocument.document_id == document_id,
    ))
    await db.execute(delete(WorkspaceDocumentChunk).where(
        WorkspaceDocumentChunk.workspace_id == workspace_id, WorkspaceDocumentChunk.document_id == document_id,
    ))
    return True

# 会话文件
def conversation_documents():
    # 构建按原顺序聚合会话关联空间资料的查询。
    # 会话读取从空间文件表组装附件，删除原文件后会话附件随即不可见。
    files = func.json_agg(aggregate_order_by(WorkspaceDocument.content, ConversationDocument.position))
    return type_coerce(
        select(files)
        .select_from(ConversationDocument)
        .join(WorkspaceDocument, and_(
            WorkspaceDocument.workspace_id == ConversationDocument.workspace_id,
            WorkspaceDocument.id == ConversationDocument.document_id,
        ))
        .where(
            ConversationDocument.workspace_id == Conversation.workspace_id,
            ConversationDocument.conversation_id == Conversation.id,
            WorkspaceDocument.status == "ready",
        )
        .correlate(Conversation)
        .scalar_subquery(),
        JSON,
    )

# 获取会话内文档
def _conversation_links(workspace_id: str, conversation_id: str):
    # 构建限定当前工作空间及会话的资料关联条件。
    return and_(ConversationDocument.workspace_id == workspace_id, ConversationDocument.conversation_id == conversation_id)

# 替换会话内文档
async def _write_links(
    db: AsyncSession, workspace_id: str, conversation_id: str, document_ids: Sequence[str], *, replace: bool,
) -> None:
    # 校验资料归属并为新增会话关联分配位置。
    if not document_ids:
        return
    document_ids = list(dict.fromkeys(document_ids))
    # Hold selected document rows while their links are written so concurrent deletion cannot leave a stale reference.
    found = await db.scalars(select(WorkspaceDocument.id)
        .where(WorkspaceDocument.workspace_id == workspace_id, WorkspaceDocument.id.in_(document_ids),
               WorkspaceDocument.status == "ready")
        .order_by(WorkspaceDocument.id)
        .with_for_update(read=True, key_share=True))
    if set(found) != set(document_ids):
        raise DocumentNotFound("Document not found")

    position = 0
    if not replace:
        position = await db.scalar(select(func.coalesce(func.max(ConversationDocument.position) + 1, 0))
            .where(_conversation_links(workspace_id, conversation_id)))
    rows = [
        {"workspace_id": workspace_id, "conversation_id": conversation_id, "document_id": identifier, "position": index}
        for index, identifier in enumerate(document_ids, start=position)
    ]
    statement = insert(ConversationDocument)
    key = [ConversationDocument.workspace_id, ConversationDocument.conversation_id, ConversationDocument.document_id]
    if replace:
        statement = statement.on_conflict_do_update(index_elements=key, set_={"position": statement.excluded.position})
    else:
        statement = statement.on_conflict_do_nothing(index_elements=key)
    await db.execute(statement, rows)

# 添加会话附件
async def attach_documents(db: AsyncSession, workspace_id: str, conversation_id: str, document_ids: Sequence[str]) -> None:
    # 为当前会话追加指定空间资料的关联。
    # The caller locks the conversation while assigning positions.
    await _write_links(db, workspace_id, conversation_id, document_ids, replace=False)


# 替换会话附件
async def replace_links(db: AsyncSession, workspace_id: str, conversation_id: str, document_ids: Sequence[str]) -> None:
    # 替换当前会话与空间资料之间的现有关联。
    # The caller locks the conversation and commits the replacement as one change.
    await _write_links(db, workspace_id, conversation_id, document_ids, replace=True)
    await db.execute(delete(ConversationDocument).where(
        _conversation_links(workspace_id, conversation_id), ConversationDocument.document_id.not_in(document_ids),
    ))
