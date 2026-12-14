from typing import Annotated

from fastapi import Depends, Request

from .auth import get_current_workspace, require_trusted_origin
from ..models.workspace import Workspace


async def workspace_access(
    request: Request, workspace: Annotated[Workspace, Depends(get_current_workspace)],
) -> Workspace:
    # 返回已授权的工作空间，并校验写请求的来源。
    if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        await require_trusted_origin(request)
    return workspace


WorkspaceAccess = Annotated[Workspace, Depends(workspace_access)]
