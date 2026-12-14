"""Store workspace tasks in PostgreSQL."""

from alembic import op
import sqlalchemy as sa


revision = "0003_tasks"
down_revision = "0002_documents"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 创建任务表及相关约束。
    op.create_table(
        "tasks",
        sa.Column("id", sa.String(80), primary_key=True),
        sa.Column("title", sa.String(160), nullable=False),
        sa.Column("description", sa.Text(), server_default="", nullable=False),
        sa.Column("status", sa.String(16), server_default="pending", nullable=False),
        sa.Column("priority", sa.String(8), server_default="normal", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("status IN ('pending', 'in_progress', 'completed')", name="task_status"),
        sa.CheckConstraint("priority IN ('low', 'normal', 'high')", name="task_priority"),
    )
    op.create_index("ix_tasks_status_due_at", "tasks", ["status", "due_at"])


def downgrade() -> None:
    # 删除任务表。
    op.drop_table("tasks")
