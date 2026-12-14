"""Create the conversation snapshot table."""

from alembic import op
import sqlalchemy as sa


revision = "0001_conversations"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 创建会话表及侧栏列表所需的索引。
    op.create_table(
        "conversations",
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("position", sa.BigInteger(), sa.Identity(), nullable=False, unique=True),
        sa.Column("title", sa.JSON(none_as_null=True), nullable=True),
        sa.Column("created_at", sa.Double(), nullable=False),
        sa.Column("updated_at", sa.Double(), nullable=False),
        sa.Column("is_pinned", sa.Boolean(), nullable=False),
        sa.Column("pinned_at", sa.Double(), nullable=True),
        sa.Column(
            "sidebar_at", sa.Double(),
            sa.Computed("CASE WHEN is_pinned THEN coalesce(pinned_at, 0.0) ELSE updated_at END"),
            nullable=False,
        ),
        sa.Column("content", sa.JSON(), nullable=False),
        sa.CheckConstraint("is_pinned OR pinned_at IS NULL", name="conversation_pin_state"),
    )
    op.create_index(
        "ix_conversations_sidebar",
        "conversations",
        [sa.text("is_pinned DESC"), sa.text("sidebar_at DESC"), sa.text("position DESC")],
    )


def downgrade() -> None:
    # 删除初始会话表。
    op.drop_table("conversations")
