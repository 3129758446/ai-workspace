"""Add accounts, sessions, workspaces and resource ownership."""

from alembic import op
import sqlalchemy as sa


revision = "0005_workspaces"
down_revision = "0004_document_chunks"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 建立账号、登录会话和工作空间表，并为既有资源增加空间归属。
    op.create_table(
        "users",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("username", sa.String(64), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.UniqueConstraint("username", name="uq_users_username"),
    )
    op.create_table(
        "user_sessions",
        sa.Column("token_digest", sa.String(64), primary_key=True),
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_user_sessions_user_expires", "user_sessions", ["user_id", "expires_at"])
    op.create_table(
        "workspaces",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("owner_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("description", sa.String(2000), nullable=False, server_default=""),
        sa.Column("learning_goal", sa.String(2000), nullable=False, server_default=""),
        sa.Column("archived_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_workspaces_owner_created", "workspaces", ["owner_id", "created_at", "id"])
    for resource in ("conversations", "tasks"):
        op.add_column(resource, sa.Column("workspace_id", sa.String(36)))
        op.create_foreign_key(f"fk_{resource}_workspace_id", resource, "workspaces", ["workspace_id"], ["id"])

    op.create_unique_constraint("uq_conversations_workspace_id_id", "conversations", ["workspace_id", "id"])
    op.create_index("ix_conversations_workspace_sidebar", "conversations", [
        "workspace_id", sa.text("is_pinned DESC"), sa.text("sidebar_at DESC"), sa.text("position DESC"),
    ])
    op.create_index("ix_tasks_workspace_id", "tasks", ["workspace_id"])


def downgrade() -> None:
    # 移除资源的空间归属，并删除账号、登录会话和工作空间表。
    op.drop_index("ix_tasks_workspace_id", table_name="tasks")
    op.drop_index("ix_conversations_workspace_sidebar", table_name="conversations")
    op.drop_constraint("uq_conversations_workspace_id_id", "conversations", type_="unique")
    for resource in ("conversations", "tasks"):
        op.drop_constraint(f"fk_{resource}_workspace_id", resource, type_="foreignkey")
        op.drop_column(resource, "workspace_id")
    op.drop_table("workspaces")
    op.drop_table("user_sessions")
    op.drop_table("users")
