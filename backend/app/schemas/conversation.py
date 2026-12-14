import math
from typing import Annotated, Any

from pydantic import (
    AfterValidator, BaseModel, Field, StrictBool, StrictFloat, StrictInt, StrictStr,
    field_validator,
)


def check_finite(value: int | float) -> int | float:
    # 拒绝会话快照中无穷大或非数值的时间字段。
    try:
        if math.isfinite(value):
            return value
    except OverflowError:
        pass
    raise ValueError("number must be finite")


FiniteNumber = Annotated[StrictInt | StrictFloat, AfterValidator(check_finite)]


class ConversationDraft(BaseModel):
    id: StrictStr
    title: StrictStr = ""
    createdAt: FiniteNumber = 0
    updatedAt: FiniteNumber = 0
    draftInput: StrictStr = ""
    messages: list[Any] = Field(default_factory=list)
    chatHistory: list[Any] = Field(default_factory=list)
    documentFiles: list[Any] = Field(default_factory=list)
    isPinned: StrictBool = False
    pinnedAt: FiniteNumber | None = None

    @field_validator("id")
    @classmethod
    def non_empty_id(cls, value: str) -> str:
        # 确保会话 ID 非空且不含空字节。
        if not value.strip() or "\0" in value:
            raise ValueError("id must be non-empty text")
        return value

    def content(self) -> dict:
        # 提取会话快照中存入正文 JSON 列的字段。
        return self.model_dump(include={"draftInput", "messages", "chatHistory"})


class ConversationRequest(BaseModel):
    conversation: ConversationDraft


class RenameRequest(BaseModel):
    title: StrictStr


class PinRequest(BaseModel):
    isPinned: StrictBool
    # The route checks the value after isPinned to retain both legacy error messages.
    pinnedAt: Any = None
