from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from ..config.auth import WORKSPACE_ID_PATTERN, get_current_user, require_trusted_origin
from ..config.database import get_database
from ..crud import workspaces
from ..schemas.auth import UserView
from ..schemas.workspace import WorkspaceItem, WorkspaceList, WorkspaceRequest, WorkspaceUpdate, WorkspaceView


router = APIRouter(prefix="/workspaces", tags=["workspaces"], dependencies=[Depends(require_trusted_origin)])

# 获取工作空间列表
@router.get("", response_model=WorkspaceList)
async def list_workspaces(user: UserView = Depends(get_current_user), db: AsyncSession = Depends(get_database)):
    # 列出当前账号拥有的工作空间。
    return {"items": await workspaces.list_workspaces(db, user.id)}

# 获取工作空间详情
@router.post("", response_model=WorkspaceItem, status_code=201)
async def create_workspace(body: WorkspaceRequest, user: UserView = Depends(get_current_user), db: AsyncSession = Depends(get_database)):
    # 为当前账号创建工作空间。
    async with db.begin():
        workspace = await workspaces.create_workspace(db, user.id, body)
        item = WorkspaceView.model_validate(workspace)
    return {"workspace": item}

# 获取工作空间详情
@router.patch("/{workspace_id}", response_model=WorkspaceItem)
async def update_workspace(
    workspace_id: str,
    body: WorkspaceUpdate,
    user: UserView = Depends(get_current_user),
    db: AsyncSession = Depends(get_database),
):
    # 更新当前账号所属空间的信息或归档状态。
    if not WORKSPACE_ID_PATTERN.fullmatch(workspace_id):
        raise HTTPException(404, "找不到该工作空间。")
    async with db.begin():
        workspace = await workspaces.update_workspace(db, user.id, workspace_id, body)
        if workspace is None:
            raise HTTPException(404, "找不到该工作空间。")
        item = WorkspaceView.model_validate(workspace)
    return {"workspace": item}
