from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator
from ..ai_core.context import ContextMode


class ChatInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ImageURL(ChatInput):
    url: Annotated[str, StringConstraints(pattern=r"^data:image/[a-zA-Z0-9.+-]+;base64,")]


class ImagePart(ChatInput):
    type: Literal["image_url"]
    image_url: ImageURL


def validate_utf8(value: str) -> str:
    # 验证输入文本可编码为 UTF-8 并存入 PostgreSQL 文本字段。
    # 资料标识会用于 PostgreSQL TEXT 查询，未配对的代理字符无法写入 UTF-8。
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise ValueError("Only UTF-8 text is accepted.") from None
    return value


DocumentIdentifier = Annotated[
    str, StringConstraints(min_length=1, max_length=200, pattern=r"^[^\x00]+$"),
    AfterValidator(validate_utf8),
]


# Validate text before the HTTP client encodes the model request as JSON.
ChatText = Annotated[str, AfterValidator(validate_utf8)]


class TextPart(ChatInput):
    type: Literal["text"]
    text: ChatText


MessagePart = Annotated[TextPart | ImagePart, Field(discriminator="type")]


class Message(ChatInput):
    role: Literal["user", "assistant"]
    content: ChatText | Annotated[list[MessagePart], Field(min_length=1)]


class ChatRequest(ChatInput):
    model: Annotated[str, StringConstraints(min_length=1, max_length=100)]
    messages: Annotated[list[Message], Field(min_length=1)]
    conversation_id: DocumentIdentifier | None = Field(default=None, alias="conversationId")
    workspace_id: DocumentIdentifier | None = Field(default=None, alias="workspaceId")
    context_mode: ContextMode | None = Field(default=None, alias="contextMode")
    document_ids: Annotated[tuple[DocumentIdentifier, ...], Field(min_length=1, max_length=20)] | None = Field(
        default=None, alias="documentIds",
    )
    note_ids: Annotated[tuple[DocumentIdentifier, ...], Field(min_length=1, max_length=12)] | None = Field(
        default=None, alias="noteIds",
    )

    @property
    def resolved_context_mode(self) -> ContextMode:
        # 兼容旧客户端直接传资料 ID 的请求，笔记单选时也无需自动检索空间文件。
        return self.context_mode or ("selected" if self.document_ids or self.note_ids else "auto")

    @model_validator(mode="after")
    def validate_document_scope(self):
        # 校验资料选择模式与文档或笔记 ID 是否匹配。
        if (self.document_ids or self.note_ids) and not self.conversation_id:
            raise ValueError("Sources require a conversation.")
        if self.context_mode == "off" and (self.document_ids or self.note_ids):
            raise ValueError("Turn off source selection to send without sources.")
        if self.context_mode == "selected" and not (self.document_ids or self.note_ids):
            raise ValueError("Select at least one source.")
        if self.context_mode == "auto" and self.document_ids:
            raise ValueError("Choose selected mode to send specific documents.")
        if (self.context_mode is not None or self.document_ids or self.note_ids) and self.messages[-1].role != "user":
            raise ValueError("The last message must be the current user question.")
        return self
