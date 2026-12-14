from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from ..ai_core.rag import MAX_DOCUMENT_CITATIONS
from .chat import DocumentIdentifier
from .task import valid_text


ContentKind = Literal["note", "artifact"]
ContentTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
                         AfterValidator(valid_text)]


def nonempty_markdown(value: str) -> str:
    # 只判断是否为空，保留 Markdown 缩进与换行。
    if not value.strip():
        raise ValueError("Content body must contain text.")
    return value


ContentBody = Annotated[str, AfterValidator(valid_text), AfterValidator(nonempty_markdown)]
ChunkPosition = Annotated[int, Field(strict=True, ge=0, le=2_147_483_647)]


class SourceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    documentId: DocumentIdentifier
    chunk: ChunkPosition
    name: Annotated[str, StringConstraints(max_length=255)] | None = None
    page: Annotated[int, Field(strict=True, ge=1, le=100)] | None = None
    version: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")] | None = None
    excerpt: Annotated[str, StringConstraints(max_length=160), AfterValidator(valid_text)] | None = None


class ContentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: ContentKind
    title: ContentTitle
    body: ContentBody
    conversationId: DocumentIdentifier | None = None
    messageId: DocumentIdentifier | None = None
    sources: list[SourceRequest] = Field(default_factory=list, max_length=MAX_DOCUMENT_CITATIONS)

    @model_validator(mode="after")
    def require_message_scope(self):
        # 校验来源消息标识与来源会话标识的关联。
        if self.messageId is not None and self.conversationId is None:
            raise ValueError("A source message requires a conversation.")
        return self


class ContentUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: ContentTitle | None = None
    body: ContentBody | None = None

    @model_validator(mode="after")
    def require_update(self):
        # 确保内容更新至少包含一个有效的修改字段。
        if not self.model_fields_set or any(getattr(self, name) is None for name in self.model_fields_set):
            raise ValueError("Provide a title or body to update.")
        return self


class SourceView(BaseModel):
    documentId: str
    name: str
    chunk: int
    available: bool
    page: int | None = None
    version: str | None = None
    excerpt: str | None = None


class ContentView(BaseModel):
    id: str
    kind: ContentKind
    title: str
    body: str
    conversationId: str | None
    conversationAvailable: bool
    messageId: str | None
    sources: list[SourceView]
    createdAt: int
    updatedAt: int


class ContentItem(BaseModel):
    content: ContentView


class ContentList(BaseModel):
    items: list[ContentView]
