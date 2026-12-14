from sqlalchemy import BigInteger, Double, ForeignKey, ForeignKeyConstraint, Index, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .conversation import Base

# 工作区文档模型
class WorkspaceDocument(Base):
    __tablename__ = "workspace_documents"

    workspace_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True,
    )
    id: Mapped[str] = mapped_column(Text, primary_key=True)
    name: Mapped[str] = mapped_column(JSON)
    size: Mapped[int] = mapped_column(BigInteger)
    type: Mapped[str] = mapped_column(JSON)
    created_at: Mapped[float] = mapped_column(Double)
    content_hash: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(Text)
    # PostgreSQL JSON preserves escaped NULs in uploaded text.
    content: Mapped[dict] = mapped_column(JSON)


class ConversationDocument(Base):
    __tablename__ = "conversation_documents"
    __table_args__ = (
        ForeignKeyConstraint(
            ["workspace_id", "conversation_id"], ["conversations.workspace_id", "conversations.id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "document_id"], ["workspace_documents.workspace_id", "workspace_documents.id"],
            ondelete="CASCADE",
        ),
        Index("ix_conversation_documents_workspace_document", "workspace_id", "document_id"),
    )

    workspace_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    conversation_id: Mapped[str] = mapped_column(Text, primary_key=True)
    document_id: Mapped[str] = mapped_column(Text, primary_key=True)
    position: Mapped[int] = mapped_column(Integer)
