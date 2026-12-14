"""Create workspace-owned documents and same-workspace conversation links."""

from alembic import op
import sqlalchemy as sa


revision = "0006_workspace_documents"
down_revision = "0005_workspaces"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 建立空间资料表和同空间的会话资料关联表。
    op.create_table(
        "workspace_documents",
        sa.Column("workspace_id", sa.String(36), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("name", sa.JSON(), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("type", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.Double(), nullable=False),
        sa.Column("content_hash", sa.String(64), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("content", sa.JSON(), nullable=False),
    )
    op.create_table(
        "conversation_documents",
        sa.Column("workspace_id", sa.String(36), primary_key=True),
        sa.Column("conversation_id", sa.Text(), primary_key=True),
        sa.Column("document_id", sa.Text(), primary_key=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["workspace_id", "conversation_id"], ["conversations.workspace_id", "conversations.id"], ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "document_id"], ["workspace_documents.workspace_id", "workspace_documents.id"], ondelete="CASCADE",
        ),
    )
    op.create_index("ix_conversation_documents_workspace_document", "conversation_documents", ["workspace_id", "document_id"])


def downgrade() -> None:
    # 删除会话资料关联表和空间资料表。
    op.drop_table("conversation_documents")
    op.drop_table("workspace_documents")
