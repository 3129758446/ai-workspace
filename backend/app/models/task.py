from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, DateTime, ForeignKey, Identity, Index, String, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from .conversation import Base

# 任务模型
class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        CheckConstraint("status IN ('pending', 'in_progress', 'completed')", name="task_status"),
        CheckConstraint("priority IN ('low', 'normal', 'high')", name="task_priority"),
        Index("ix_tasks_status_due_at", "status", "due_at"),
        UniqueConstraint("workspace_id", "id", name="uq_tasks_workspace_id_id"),
    )

    row_id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    id: Mapped[str] = mapped_column(String(80))
    workspace_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("workspaces.id", name="fk_tasks_workspace_id"), index=True,
    )
    title: Mapped[str] = mapped_column(String(160))
    description: Mapped[str] = mapped_column(Text, server_default="")
    status: Mapped[str] = mapped_column(String(16), server_default="pending")
    priority: Mapped[str] = mapped_column(String(8), server_default="normal")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
