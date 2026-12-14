"""Store physical page and text offsets for vector-indexed PDF chunks."""

import sqlalchemy as sa
from alembic import op

revision = "0009_pdf_chunk_locations"
down_revision = "0008_workspace_contents"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 为向量片段增加 PDF 物理页码和页内文本偏移。
    op.add_column("workspace_document_chunks", sa.Column("page", sa.Integer(), nullable=True))
    op.add_column("workspace_document_chunks", sa.Column("text_offset", sa.Integer(), nullable=True))


def downgrade() -> None:
    # 移除向量片段的 PDF 页码和文本偏移字段。
    op.drop_column("workspace_document_chunks", "text_offset")
    op.drop_column("workspace_document_chunks", "page")
