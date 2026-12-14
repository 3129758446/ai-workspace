from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession

from ..config.access import WorkspaceAccess
from ..config.database import get_database
from ..crud import tasks
from ..schemas.task import TaskImport, TaskItem, TaskList, TaskRequest, TaskUpdate


router = APIRouter(prefix="/tasks", tags=["tasks"])

# 获取任务列表
@router.get("", response_model=TaskList)
async def list_tasks(workspace: WorkspaceAccess, db: AsyncSession = Depends(get_database)):
    # 返回当前工作空间的任务清单。
    return {"items": await tasks.list_tasks(db, workspace.id)}

# 获取任务详情
@router.post("", response_model=TaskItem, status_code=201)
async def create_task(body: TaskRequest, workspace: WorkspaceAccess, db: AsyncSession = Depends(get_database)):
    # 校验并保存当前工作空间的新任务。
    async with db.begin():
        return {"task": await tasks.create_task(db, body, workspace.id)}

# 导入任务
@router.post("/import", status_code=204)
async def import_tasks(body: TaskImport, workspace: WorkspaceAccess, db: AsyncSession = Depends(get_database)):
    # 将旧客户端提交的任务导入当前工作空间。
    async with db.begin():
        await tasks.import_legacy_tasks(db, body.items, workspace.id)
    return Response(status_code=204)

# 获取任务详情
@router.patch("/{task_id}", response_model=TaskItem)
async def update_task(task_id: str, body: TaskUpdate, workspace: WorkspaceAccess,
                      db: AsyncSession = Depends(get_database)):
    # 更新当前空间内指定任务的部分字段。
    async with db.begin():
        task = await tasks.update_task(db, task_id, body, workspace.id)
        if task is None:
            raise HTTPException(404, "找不到该任务。")
        return {"task": task}

# 删除任务
@router.delete("/{task_id}", status_code=204)
async def delete_task(task_id: str, workspace: WorkspaceAccess, db: AsyncSession = Depends(get_database)):
    # 删除当前空间内指定的任务并返回相应状态。
    async with db.begin():
        if not await tasks.delete_task(db, task_id, workspace.id):
            raise HTTPException(404, "找不到该任务。")
    return Response(status_code=204)
