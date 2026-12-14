import math
from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import case, delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..models.task import Task
from ..schemas.task import LegacyTask, TaskRequest, TaskUpdate, TaskView

def task_view(task: Task, now: datetime) -> TaskView:
    """查询时计算剩余和逾期秒数，已完成任务停止计时。"""
    seconds = (task.due_at - now).total_seconds() if task.due_at and task.status != "completed" else None
    overdue = seconds is not None and seconds < 0
    return TaskView(
        id=task.id, title=task.title, description=task.description, status=task.status, priority=task.priority,
        createdAt=task.created_at, updatedAt=task.updated_at, dueAt=task.due_at,
        completedAt=task.completed_at, remainingSeconds=max(0, math.ceil(seconds)) if seconds is not None else None,
        overdueSeconds=math.ceil(-seconds) if overdue else None,
        overdue=overdue,
    )

# 列出任务
async def list_tasks(db: AsyncSession, workspace_id: str) -> list[TaskView]:
    # 按工作空间查询任务，并组装带时间状态的列表。
    records = await db.scalars(select(Task).where(Task.workspace_id == workspace_id).order_by(
        (Task.status == "completed"), Task.due_at.asc().nulls_last(),
        case({"high": 0, "normal": 1, "low": 2}, value=Task.priority),
        Task.created_at.desc(), Task.id,
    ))
    now = datetime.now(UTC)
    return [task_view(task, now) for task in records]

# 创建任务
async def create_task(db: AsyncSession, draft: TaskRequest, workspace_id: str) -> TaskView:
    # 在当前工作空间创建一条任务。
    task = Task(id=f"task-{uuid4().hex}", workspace_id=workspace_id, **draft.model_dump())
    db.add(task)
    await db.flush()
    return task_view(task, datetime.now(UTC))

# 更新任务
async def update_task(db: AsyncSession, identifier: str, draft: TaskUpdate, workspace_id: str) -> TaskView | None:
    # 更新任务提交的字段，并按状态变化维护完成时间。
    changes = draft.model_dump(exclude_unset=True)
    now = datetime.now(UTC)
    scope = (Task.id == identifier, Task.workspace_id == workspace_id)
    if not changes:
        task = await db.scalar(select(Task).where(*scope))
    else:
        if "status" in changes:
            # 重复提交完成状态时保留原完成时间，重新打开时清空。
            changes["completed_at"] = (
                case((Task.status == "completed", Task.completed_at), else_=now)
                if changes["status"] == "completed" else None
            )
        statement = update(Task).where(*scope).values(**changes, updated_at=now).returning(Task)
        task = await db.scalar(statement)
    return task_view(task, now) if task is not None else None

# 删除任务
async def delete_task(db: AsyncSession, identifier: str, workspace_id: str) -> bool:
    # 删除当前工作空间内指定的任务。
    statement = delete(Task).where(Task.id == identifier, Task.workspace_id == workspace_id).returning(Task.id)
    return await db.scalar(statement) is not None

# 导入旧任务
async def import_legacy_tasks(db: AsyncSession, items: list[LegacyTask], workspace_id: str) -> None:
    # 将旧任务批量导入当前空间，保留同 ID 的已有记录。
    if not items:
        return
    # 在各自空间保留浏览器 ID，重复导入时保留已经修改过的任务。
    values = [{
        "id": item.id,
        "workspace_id": workspace_id,
        "title": item.title,
        "status": "completed" if item.completed else "pending",
        "created_at": datetime.fromtimestamp(int(item.id.split("-")[1]) / 1000, tz=UTC),
    } for item in items]
    await db.execute(insert(Task).on_conflict_do_nothing(constraint="uq_tasks_workspace_id_id"), values)
