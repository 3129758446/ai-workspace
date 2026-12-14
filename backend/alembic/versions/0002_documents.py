"""Move conversation documents to their own table."""

from alembic import op
import sqlalchemy as sa

from app.models.document import document_rows


revision = "0002_documents"
down_revision = "0001_conversations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 创建旧会话附件表，并迁移原来内嵌在快照中的附件。
    documents = op.create_table(
        "documents",
        sa.Column("conversation_id", sa.Text(), sa.ForeignKey("conversations.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("name", sa.JSON(), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=True),
        sa.Column("content", sa.JSON(), nullable=False),
    )
    op.create_index("ix_documents_conversation_position", "documents", ["conversation_id", "position"])
    connection = op.get_bind()
    # Keep conversation writes out until the existing rows are moved.
    connection.execute(sa.text("LOCK TABLE conversations IN SHARE ROW EXCLUSIVE MODE"))
    conversations = sa.table("conversations", sa.column("id", sa.Text), sa.column("content", sa.JSON))
    for row in connection.execute(sa.select(conversations)):
        if "documentFiles" not in row.content:
            continue
        content = dict(row.content)
        files = content.pop("documentFiles")
        batch = list(document_rows(row.id, files)) if isinstance(files, list) else []
        if batch:
            connection.execute(documents.insert(), batch)
        connection.execute(conversations.update().where(conversations.c.id == row.id).values(content=content))


def downgrade() -> None:
    # 将旧附件恢复到会话快照，并删除独立附件表。
    connection = op.get_bind()
    connection.execute(sa.text("LOCK TABLE conversations IN SHARE ROW EXCLUSIVE MODE"))
    conversations = sa.table("conversations", sa.column("id", sa.Text), sa.column("content", sa.JSON))
    documents = sa.table(
        "documents", sa.column("conversation_id", sa.Text), sa.column("position", sa.Integer), sa.column("content", sa.JSON),
    )
    for row in connection.execute(sa.select(conversations)):
        files = connection.scalars(sa.select(documents.c.content)
            .where(documents.c.conversation_id == row.id).order_by(documents.c.position)).all()
        restored = {**row.content, "documentFiles": files}
        connection.execute(conversations.update().where(conversations.c.id == row.id).values(content=restored))
    op.drop_table("documents")
