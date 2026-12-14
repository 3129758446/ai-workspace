from pgvector.sqlalchemy import Vector
from sqlalchemy import ForeignKeyConstraint, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .conversation import Base

# 工作区文档分块模型
class WorkspaceDocumentChunk(Base):
    __tablename__ = "workspace_document_chunks"
    __table_args__ = (
        ForeignKeyConstraint(
            ["workspace_id", "document_id"], ["workspace_documents.workspace_id", "workspace_documents.id"],
            ondelete="CASCADE", name="fk_workspace_chunks_file",
        ),
    )

    workspace_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    document_id: Mapped[str] = mapped_column(Text, primary_key=True)
    position: Mapped[int] = mapped_column(Integer, primary_key=True)
    version: Mapped[str] = mapped_column(String(64))
    text: Mapped[str] = mapped_column(Text)
    page: Mapped[int | None] = mapped_column(Integer)
    text_offset: Mapped[int | None] = mapped_column(Integer)
    embedding: Mapped[list[float]] = mapped_column(Vector(1024))
