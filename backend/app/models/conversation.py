from sqlalchemy import BigInteger, Boolean, CheckConstraint, Computed, Double, ForeignKey, Identity, Index, JSON, String, Text, UniqueConstraint
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass

# 会话模型
class Conversation(Base):
    __tablename__ = "conversations"
    __table_args__ = (
        CheckConstraint("is_pinned OR pinned_at IS NULL", name="conversation_pin_state"),
        UniqueConstraint("workspace_id", "id", name="uq_conversations_workspace_id_id"),
    )

    id: Mapped[str] = mapped_column(Text, primary_key=True)
    workspace_id: Mapped[str | None] = mapped_column(String(36), ForeignKey("workspaces.id", name="fk_conversations_workspace_id"))
    position: Mapped[int] = mapped_column(BigInteger, Identity(), unique=True)
    title: Mapped[str | None] = mapped_column(JSON(none_as_null=True))
    created_at: Mapped[float] = mapped_column(Double)
    updated_at: Mapped[float] = mapped_column(Double)
    is_pinned: Mapped[bool] = mapped_column(Boolean)
    pinned_at: Mapped[float | None] = mapped_column(Double)
    # 置顶项按置顶时间排序，其余按最近更新时间排序。
    sidebar_at: Mapped[float] = mapped_column(
        Double,
        Computed("CASE WHEN is_pinned THEN coalesce(pinned_at, 0.0) ELSE updated_at END"),
    )
    # JSON preserves escaped characters in uploaded text, including a UTF-8 NUL.
    content: Mapped[dict] = mapped_column(JSON)


LIST_ORDER = (
    Conversation.is_pinned.desc(),
    Conversation.sidebar_at.desc(),
    Conversation.position.desc(),
)
Index("ix_conversations_sidebar", *LIST_ORDER)
Index("ix_conversations_workspace_sidebar", Conversation.workspace_id, *LIST_ORDER)
