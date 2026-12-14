import re
from collections.abc import Iterable
from typing import Any

from sqlalchemy import BigInteger, ForeignKey, Index, Integer, JSON, Text
from sqlalchemy.orm import Mapped, mapped_column

from .conversation import Base

# 文档模型
class Document(Base):
    __tablename__ = "documents"

    conversation_id: Mapped[str] = mapped_column(
        Text, ForeignKey("conversations.id", ondelete="CASCADE"), primary_key=True,
    )
    id: Mapped[str] = mapped_column(Text, primary_key=True)
    position: Mapped[int] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(JSON)
    size: Mapped[int | None] = mapped_column(BigInteger)
    # JSON keeps legacy attachments intact, including escaped NULs and lone surrogates.
    content: Mapped[Any] = mapped_column(JSON)


Index("ix_documents_conversation_position", Document.conversation_id, Document.position)


def document_rows(conversation_id: str, files: list[Any]) -> Iterable[dict]:
    # 将旧会话附件转换为按原顺序写入数据库的记录。
    def file_id(file):
        # 从旧附件中提取可用于数据库查询的有效 ID。
        value = file.get("id") if isinstance(file, dict) else None
        return value if isinstance(value, str) and value and not re.search(r"[\x00\ud800-\udfff]", value) else None

    ids = [file_id(file) for file in files]
    reserved = set(ids)
    used = set()
    for position, (file, identifier) in enumerate(zip(files, ids)):
        if identifier is None or identifier in used:
            identifier = f"legacy-{position}"
            while identifier in reserved:
                identifier = f"legacy-{identifier}"
        used.add(identifier)
        name = file.get("name") if isinstance(file, dict) else None
        size = file.get("size") if isinstance(file, dict) else None
        yield {
            "id": identifier,
            "conversation_id": conversation_id,
            "position": position,
            "name": name if isinstance(name, str) and name else "未命名文档",
            "size": size if type(size) is int and 0 <= size <= 2**53 - 1 else None,
            "content": file,
        }
