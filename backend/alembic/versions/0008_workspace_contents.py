"""Store workspace notes and artifacts with independent source snapshots."""

import sqlalchemy as sa
from alembic import op


revision = "0008_workspace_contents"
down_revision = "0007_workspace_document_chunks"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 创建工作空间的笔记与成果表。
    op.create_table(
        "workspace_contents",
        sa.Column("workspace_id", sa.String(36), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("conversation_id", sa.Text()),
        sa.Column("message_id", sa.Text()),
        sa.Column("sources", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.BigInteger(), nullable=False),
        sa.Column("updated_at", sa.BigInteger(), nullable=False),
        sa.CheckConstraint("kind IN ('note', 'artifact')", name="ck_workspace_contents_kind"),
    )
    op.create_index(
        "ix_workspace_contents_recent", "workspace_contents", ["workspace_id", sa.text("updated_at DESC"), "id"],
    )


def downgrade() -> None:
    # 删除工作空间的笔记与成果表。
    op.drop_table("workspace_contents")
