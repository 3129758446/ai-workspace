"""Store vector chunks independently of individual conversations."""

import sqlalchemy as sa
from alembic import op
from pgvector.sqlalchemy import Vector


revision = "0007_workspace_document_chunks"
down_revision = "0006_workspace_documents"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 建立按空间和文档归属存储的向量片段表。
    op.create_table(
        "workspace_document_chunks",
        sa.Column("workspace_id", sa.String(36), primary_key=True),
        sa.Column("document_id", sa.Text(), primary_key=True),
        sa.Column("position", sa.Integer(), primary_key=True),
        sa.Column("version", sa.String(64), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("embedding", Vector(1024), nullable=False),
        sa.ForeignKeyConstraint(
            ["workspace_id", "document_id"], ["workspace_documents.workspace_id", "workspace_documents.id"],
            name="fk_workspace_chunks_file", ondelete="CASCADE",
        ),
    )


def downgrade() -> None:
    # 删除空间文档向量片段表。
    op.drop_table("workspace_document_chunks")
