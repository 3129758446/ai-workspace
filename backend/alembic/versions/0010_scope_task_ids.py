"""Allow the same public task ID to be imported into distinct workspaces."""

import sqlalchemy as sa
from alembic import op

revision = "0010_scope_task_ids"
down_revision = "0009_pdf_chunk_locations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 将任务公开 ID 的唯一范围改为工作空间，并引入独立行主键。
    # A separate row key preserves unassigned tasks from pre-workspace databases.
    op.add_column("tasks", sa.Column("row_id", sa.BigInteger(), sa.Identity(), nullable=False))
    op.drop_constraint("tasks_pkey", "tasks", type_="primary")
    op.create_primary_key("tasks_pkey", "tasks", ["row_id"])
    op.create_unique_constraint("uq_tasks_workspace_id_id", "tasks", ["workspace_id", "id"])


def downgrade() -> None:
    # 将任务公开 ID 恢复为全局主键。
    # PostgreSQL rejects this transactional downgrade if a public ID is already shared.
    op.drop_constraint("uq_tasks_workspace_id_id", "tasks", type_="unique")
    op.drop_constraint("tasks_pkey", "tasks", type_="primary")
    op.create_primary_key("tasks_pkey", "tasks", ["id"])
    op.drop_column("tasks", "row_id")
