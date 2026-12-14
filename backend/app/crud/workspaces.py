from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models.workspace import Workspace
from ..schemas.workspace import WorkspaceRequest, WorkspaceUpdate


async def list_workspaces(db: AsyncSession, owner_id: str) -> list[Workspace]:
    # 查询指定账号拥有的工作空间。
    result = await db.scalars(select(Workspace).where(Workspace.owner_id == owner_id).order_by(
        Workspace.created_at, Workspace.id,
    ))
    return list(result)

# 创建工作区
async def create_workspace(db: AsyncSession, owner_id: str, body: WorkspaceRequest) -> Workspace:
    # 为指定账号创建工作空间。
    workspace = Workspace(id=str(uuid4()), owner_id=owner_id, **body.model_dump())
    db.add(workspace)
    await db.flush()
    return workspace

# 更新工作区
async def update_workspace(
    db: AsyncSession, owner_id: str, workspace_id: str, body: WorkspaceUpdate,
) -> Workspace | None:
    # 更新指定账号的空间信息或归档状态。
    # 用行锁串行处理归档与更新，重复提交相同归档状态时保留原时间。
    workspace = await db.scalar(select(Workspace).where(
        Workspace.id == workspace_id, Workspace.owner_id == owner_id,
    ).with_for_update())
    if workspace is None:
        return None

    changes = body.model_dump(exclude_unset=True)
    archived = changes.pop("archived", None)
    now = datetime.now(UTC)
    if archived is not None and archived != (workspace.archived_at is not None):
        changes["archived_at"] = now if archived else None
    if any(getattr(workspace, name) != value for name, value in changes.items()):
        for name, value in changes.items():
            setattr(workspace, name, value)
        workspace.updated_at = now
    return workspace
