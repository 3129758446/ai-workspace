from datetime import datetime
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StrictBool, StringConstraints, model_validator

from .task import valid_text


WorkspaceName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), AfterValidator(valid_text)]
WorkspaceText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000), AfterValidator(valid_text)]


class WorkspaceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: WorkspaceName
    description: WorkspaceText = ""
    learning_goal: WorkspaceText = Field(default="", alias="learningGoal")


class WorkspaceUpdate(WorkspaceRequest):
    name: WorkspaceName | None = None
    description: WorkspaceText | None = None
    learning_goal: WorkspaceText | None = Field(default=None, alias="learningGoal")
    archived: StrictBool | None = None

    @model_validator(mode="after")
    def validate_updates(self):
        # 拒绝将已提交的空间字段设置为空值。
        for name in self.model_fields_set:
            if getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null.")
        return self


class WorkspaceView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    description: str
    learning_goal: str = Field(serialization_alias="learningGoal")
    archived_at: datetime | None = Field(serialization_alias="archivedAt")
    created_at: datetime = Field(serialization_alias="createdAt")
    updated_at: datetime = Field(serialization_alias="updatedAt")


class WorkspaceItem(BaseModel):
    workspace: WorkspaceView


class WorkspaceList(BaseModel):
    items: list[WorkspaceView]
