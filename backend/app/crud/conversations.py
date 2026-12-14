from time import time_ns

from pydantic import ValidationError
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..models.conversation import LIST_ORDER, Conversation
from ..schemas.conversation import ConversationDraft
from ..schemas.document import DocumentUpload
from .documents import conversation_documents, replace_documents
from . import workspace_documents

# 毫秒级时间戳
def now_ms() -> int:
    # 返回毫秒级 Unix 时间戳。
    return time_ns() // 1_000_000

# 会话列表
def list_item(row) -> dict:
    # 将数据库会话行转换为侧栏摘要。
    return {
        "id": row.id,
        "title": row.title or "新会话",
        "createdAt": row.created_at,
        "updatedAt": row.updated_at,
        "isPinned": row.is_pinned,
        "pinnedAt": row.pinned_at,
    }

# 会话详情
def snapshot(row: Conversation, document_files: list | None = None) -> dict:
    # 将会话记录和附件组装成完整快照。
    result = list_item(row)
    # 默认标题只用于侧栏，详情保留旧接口省略 title 的行为。
    if row.title is None:
        del result["title"]
    else:
        result["title"] = row.title
    return {**result, **row.content, "documentFiles": document_files or []}

# 列表
async def list_conversations(session: AsyncSession, workspace_id: str) -> list[dict]:
    # 查询当前工作空间的会话侧栏列表。
    # 侧栏只读元数据，消息和文档留到打开会话时加载。
    rows = await session.execute(
        select(
            Conversation.id, Conversation.title, Conversation.created_at,
            Conversation.updated_at, Conversation.is_pinned, Conversation.pinned_at,
        ).where(Conversation.workspace_id == workspace_id).order_by(*LIST_ORDER)
    )
    return [list_item(row) for row in rows]

# 获取会话详情
async def get_conversation(session: AsyncSession, conversation_id: str, workspace_id: str) -> dict | None:
    # 读取当前空间的会话详情，并合并新旧附件。
    result = await session.execute(
        select(Conversation, conversation_documents(), workspace_documents.conversation_documents()).where(
            Conversation.id == conversation_id, Conversation.workspace_id == workspace_id,
        ),
    )
    row = result.one_or_none()
    if row is None:
        return None
    conversation, legacy, files = row
    identifiers = {item["id"] for item in files or []}
    legacy_only = [item for item in legacy or [] if not (
        isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"] in identifiers
    )]
    return snapshot(conversation, [*legacy_only, *(files or [])])

# 新增会话
async def upsert_conversation(
    session: AsyncSession, draft: ConversationDraft, workspace_id: str, *, preserve_pin: bool,
) -> Conversation | None:
    """在同一事务中保存会话和显式提交的附件快照。"""
    now = now_ms()
    statement = insert(Conversation).values(
        id=draft.id,
        workspace_id=workspace_id,
        title=draft.title if "title" in draft.model_fields_set else None,
        created_at=draft.createdAt if "createdAt" in draft.model_fields_set else now,
        updated_at=draft.updatedAt or now,
        is_pinned=draft.isPinned,
        pinned_at=draft.pinnedAt if draft.isPinned else None,
        content=draft.content(),
    )
    incoming = statement.excluded
    changes = {
        "title": incoming.title,
        "created_at": (
            incoming.created_at if "createdAt" in draft.model_fields_set else Conversation.created_at
        ),
        "updated_at": incoming.updated_at,
        "content": incoming.content,
    }
    # PUT 可能带着旧快照，只在 POST 时覆盖已有会话的置顶状态。
    if not preserve_pin:
        changes.update(is_pinned=incoming.is_pinned, pinned_at=incoming.pinned_at)
    statement = statement.on_conflict_do_update(
        index_elements=[Conversation.id], set_=changes, where=Conversation.workspace_id == workspace_id,
    )
    rows = await session.scalars(statement.returning(Conversation))
    conversation = rows.one_or_none()
    # 会话行锁持有到事务提交，附件上传和快照保存会按顺序写入。
    if conversation is not None and "documentFiles" in draft.model_fields_set:
        await replace_attachment_snapshot(session, workspace_id, draft.id, draft.documentFiles)
    return conversation

# 更新会话
async def update_conversation(session: AsyncSession, conversation_id: str, workspace_id: str, **changes) -> bool:
    # 更新当前工作空间中指定会话的字段。
    statement = update(Conversation).where(
        Conversation.id == conversation_id, Conversation.workspace_id == workspace_id,
    ).values(**changes)
    return await session.scalar(statement.returning(Conversation.id)) is not None

 # 替换附件快照
async def replace_attachment_snapshot(session: AsyncSession, workspace_id: str, conversation_id: str,
                                      files: list) -> None:
    """完整的附件写入资料库，保留历史快照中缺少上传字段的记录。"""
    uploads: dict[str, DocumentUpload] = {}
    legacy = []
    for file in files:
        try:
            upload = DocumentUpload.model_validate(file)
        except ValidationError:
            legacy.append(file)
            continue
        if upload.id in uploads and uploads[upload.id] != upload:
            raise workspace_documents.DocumentConflict("Document ID is already in use")
        uploads[upload.id] = upload
    await workspace_documents.merge_documents(session, workspace_id, list(uploads.values()))
    await workspace_documents.replace_links(session, workspace_id, conversation_id, list(uploads))
    await replace_documents(session, conversation_id, legacy)

# 确保会话在空间内
async def ensure_workspace_conversation(session: AsyncSession, conversation_id: str, workspace_id: str,
                                        *, lock: bool = False) -> bool:
    """首次发送可能早于自动保存，只允许在当前空间新建或读取会话。"""
    now = now_ms()
    await session.execute(insert(Conversation).values(
        id=conversation_id, workspace_id=workspace_id, created_at=now, updated_at=now, is_pinned=False,
        content={"messages": [], "chatHistory": [], "draftInput": ""},
    ).on_conflict_do_nothing(index_elements=[Conversation.id]))
    query = select(Conversation.id).where(Conversation.id == conversation_id, Conversation.workspace_id == workspace_id)
    return await session.scalar(query.with_for_update() if lock else query) is not None

# 重命名会话
async def rename_conversation(session: AsyncSession, conversation_id: str, workspace_id: str, title: str) -> bool:
    # 修改当前空间内会话的标题。
    return await update_conversation(
        session, conversation_id, workspace_id, title=title.strip() or Conversation.title, updated_at=now_ms(),
    )

# 附加文档到会话中
async def clear_messages(session: AsyncSession, conversation_id: str, workspace_id: str) -> bool:
    # 清空会话消息及附件关联，保留空间资料。
    updated = await update_conversation(
        session, conversation_id, workspace_id, updated_at=now_ms(),
        content={"messages": [], "chatHistory": [], "draftInput": ""},
    )
    if updated:
        await replace_documents(session, conversation_id, [])
        await workspace_documents.replace_links(session, workspace_id, conversation_id, [])
    return updated

# 删除会话
async def delete_conversation(session: AsyncSession, conversation_id: str, workspace_id: str) -> bool:
    # 删除当前空间内指定的会话。
    statement = delete(Conversation).where(Conversation.id == conversation_id, Conversation.workspace_id == workspace_id)
    return await session.scalar(statement.returning(Conversation.id)) is not None
