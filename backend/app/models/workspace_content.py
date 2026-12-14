from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, Index, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .conversation import Base

# 工作区内容模型
class WorkspaceContent(Base):
    __tablename__ = "workspace_contents"
    __table_args__ = (
        CheckConstraint("kind IN ('note', 'artifact')", name="ck_workspace_contents_kind"),
    )

    workspace_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True,
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    kind: Mapped[str] = mapped_column(String(8))
    title: Mapped[str] = mapped_column(Text)
    body: Mapped[str] = mapped_column(Text)
    conversation_id: Mapped[str | None] = mapped_column(Text)
    message_id: Mapped[str | None] = mapped_column(Text)
    sources: Mapped[list[dict]] = mapped_column(JSON)
    created_at: Mapped[int] = mapped_column(BigInteger)
    updated_at: Mapped[int] = mapped_column(BigInteger)


Index("ix_workspace_contents_recent", WorkspaceContent.workspace_id, WorkspaceContent.updated_at.desc(),
      WorkspaceContent.id)
