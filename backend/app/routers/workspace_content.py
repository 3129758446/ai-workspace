from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from ..config.access import workspace_access
from ..config.database import get_database
from ..crud import workspace_content
from ..models.workspace_content import WorkspaceContent
from ..schemas.workspace_content import ContentItem, ContentKind, ContentList, ContentRequest, ContentUpdate


router = APIRouter(
    prefix="/workspaces/{workspace_id}/contents", tags=["workspace contents"],
    dependencies=[Depends(workspace_access)],
)
Database = Annotated[AsyncSession, Depends(get_database)]
NOT_FOUND = "找不到该内容。"

# 获取内容列表
@router.get("", response_model=ContentList, response_model_exclude_unset=True)
async def list_contents(workspace_id: str, db: Database, kind: ContentKind | None = None):
    # 查询当前空间的笔记或成果列表。
    rows = await workspace_content.list_contents(db, workspace_id, kind)
    return {"items": await workspace_content.content_views(db, workspace_id, rows)}


@router.post("", response_model=ContentItem, status_code=201, response_model_exclude_unset=True)
async def create_content(workspace_id: str, payload: ContentRequest, db: Database):
    # 保存当前空间内的新笔记或成果，并返回其视图。
    try:
        row = await workspace_content.create_content(db, workspace_id, payload)
    except workspace_content.SourceNotFound as error:
        raise HTTPException(404, str(error)) from error
    [view] = await workspace_content.content_views(db, workspace_id, [row])
    await db.commit()
    return {"content": view}

# 获取内容详情
@router.get("/{content_id}", response_model=ContentItem, response_model_exclude_unset=True)
async def get_content(workspace_id: str, content_id: UUID, db: Database):
    # 读取当前空间内指定内容及其来源信息。
    row = await db.get(WorkspaceContent, (workspace_id, str(content_id)))
    if row is None:
        raise HTTPException(404, NOT_FOUND)
    [view] = await workspace_content.content_views(db, workspace_id, [row])
    return {"content": view}

# 更新内容
@router.patch("/{content_id}", response_model=ContentItem, response_model_exclude_unset=True)
async def patch_content(workspace_id: str, content_id: UUID, payload: ContentUpdate, db: Database):
    # 修改当前空间内指定内容的标题或正文。
    row = await workspace_content.update_content(db, workspace_id, str(content_id), payload)
    if row is None:
        raise HTTPException(404, NOT_FOUND)
    [view] = await workspace_content.content_views(db, workspace_id, [row])
    await db.commit()
    return {"content": view}

# 删除内容
@router.delete("/{content_id}", status_code=204)
async def delete_content(workspace_id: str, content_id: UUID, db: Database):
    # 删除当前空间内指定的笔记或成果。
    if not await workspace_content.delete_content(db, workspace_id, str(content_id)):
        raise HTTPException(404, NOT_FOUND)
    await db.commit()
