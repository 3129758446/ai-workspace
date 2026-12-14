from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator


TaskStatus = Literal["pending", "in_progress", "completed"]
TaskPriority = Literal["low", "normal", "high"]


def valid_text(value: str) -> str:
    # 校验任务标题或说明中的字符可以写入数据库。
    if "\0" in value:
        raise ValueError("Text cannot contain NUL.")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as error:
        raise ValueError("Text must be valid Unicode.") from error
    return value


TaskTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160), AfterValidator(valid_text)]
TaskDescription = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000), AfterValidator(valid_text)]


class TaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: TaskTitle
    description: TaskDescription = ""
    priority: TaskPriority = "normal"
    due_at: AwareDatetime | None = Field(default=None, alias="dueAt")


class TaskUpdate(TaskRequest):
    title: TaskTitle | None = None
    description: TaskDescription | None = None
    priority: TaskPriority | None = None
    status: TaskStatus | None = None

    @model_validator(mode="after")
    def validate_updates(self):
        # 校验任务更新中的显式空值，仅允许清空截止时间。
        for name in self.model_fields_set - {"due_at"}:
            if getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null.")
        return self


class LegacyTask(BaseModel):
    id: Annotated[str, StringConstraints(pattern=r"^task-[0-9]{13}-[a-f0-9]{0,32}$")]
    title: TaskTitle
    completed: bool


class TaskImport(BaseModel):
    items: list[LegacyTask] = Field(max_length=100)


class TaskView(BaseModel):
    id: str
    title: str
    description: str
    priority: TaskPriority
    status: TaskStatus
    createdAt: datetime
    updatedAt: datetime
    dueAt: datetime | None
    completedAt: datetime | None
    remainingSeconds: int | None
    overdueSeconds: int | None
    overdue: bool


class TaskItem(BaseModel):
    task: TaskView


class TaskList(BaseModel):
    items: list[TaskView]
