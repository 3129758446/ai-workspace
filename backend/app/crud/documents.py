from typing import Any

from sqlalchemy import JSON, Text, cast, delete, func, select, type_coerce
from sqlalchemy.dialects.postgresql import aggregate_order_by, insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..models.conversation import Conversation
from ..models.document import Document, document_rows


# 会话内文档列表
def conversation_documents():
    # 构建按原会话顺序聚合旧附件内容的查询表达式。
    files = func.json_agg(aggregate_order_by(Document.content, Document.position))
    return type_coerce(
        select(files).where(Document.conversation_id == Conversation.id).scalar_subquery(),
        JSON,
    )

# 写入文档
async def write_documents(db: AsyncSession, rows: list[dict]) -> None:
    # 批量写入旧附件，并更新内容或位置发生变化的记录。
    if rows:
        statement = insert(Document)
        incoming = statement.excluded
        await db.execute(
            statement.on_conflict_do_update(
                index_elements=[Document.conversation_id, Document.id],
                set_={"position": incoming.position, "name": incoming.name,
                      "size": incoming.size, "content": incoming.content},
                where=Document.position.is_distinct_from(incoming.position)
                | cast(Document.content, Text).is_distinct_from(cast(incoming.content, Text)),
            ),
            rows,
        )

# 替换会话内文档
async def replace_documents(db: AsyncSession, conversation_id: str, files: list[Any]) -> None:
    """兼容旧会话内嵌附件。调用方已锁定会话并负责提交。"""
    rows = list(document_rows(conversation_id, files))
    await write_documents(db, rows)
    await db.execute(
        delete(Document).where(
            Document.conversation_id == conversation_id,
            Document.id.not_in([row["id"] for row in rows]),
        ),
    )

# 文档列表
async def list_documents(db: AsyncSession, workspace_id: str) -> list[dict]:
    # 查询当前空间内旧会话附件的元数据及来源会话。
    result = await db.execute(
        select(
            Document.id, Document.conversation_id, Conversation.title,
            Document.name, Document.size,
        )
        .join(Conversation, Conversation.id == Document.conversation_id)
        .where(Conversation.workspace_id == workspace_id)
        .order_by(Conversation.updated_at.desc(), Conversation.position.desc(), Document.position),
    )
    return [
        {
            "id": row.id,
            "conversationId": row.conversation_id,
            "conversationTitle": row.title or "新会话",
            "name": row.name,
            "size": row.size,
        }
        for row in result
    ]

# 获取文档详情
async def get_document(db: AsyncSession, conversation_id: str, document_id: str) -> dict | None:
    # 按会话 ID 和文档 ID 读取旧附件的可预览正文。
    row = await db.get(Document, (conversation_id, document_id))
    if row is None:
        return None
    content = row.content
    if isinstance(content, str):
        return {"text": content}
    if isinstance(content, dict):
        for key in ("text", "content", "summary"):
            value = content.get(key)
            if isinstance(value, str) and value:
                return {"text": value}
    return {"text": ""}
