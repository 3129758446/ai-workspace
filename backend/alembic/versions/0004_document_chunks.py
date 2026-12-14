"""Create the conversation-scoped pgvector document index."""

from alembic import op
from pgvector.sqlalchemy import Vector
import sqlalchemy as sa


revision = "0004_document_chunks"
down_revision = "0003_tasks"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 启用 pgvector 并创建早期会话文档向量表。
    op.execute("CREATE EXTENSION IF NOT EXISTS vector")
    op.create_table(
        "document_chunks",
        sa.Column("conversation_id", sa.Text(), primary_key=True),
        sa.Column("document_id", sa.Text(), primary_key=True),
        sa.Column("position", sa.Integer(), primary_key=True),
        sa.Column("version", sa.String(64), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("embedding", Vector(1024), nullable=False),
        sa.ForeignKeyConstraint(
            ["conversation_id", "document_id"], ["documents.conversation_id", "documents.id"],
            ondelete="CASCADE", name="fk_document_chunks_documents",
        ),
    )


def downgrade() -> None:
    # 删除早期会话文档向量表。
    # The database may have other consumers of the vector extension.
    op.drop_table("document_chunks")
