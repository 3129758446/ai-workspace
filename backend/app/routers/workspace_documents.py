from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path
from sqlalchemy.ext.asyncio import AsyncSession

from ..config.access import WorkspaceAccess
from ..config.database import get_database
from ..crud import workspace_documents
from ..schemas.chat import DocumentIdentifier
from ..schemas.document import DocumentBatch
from ..schemas.workspace_document import WorkspaceDocumentDetail, WorkspaceDocumentList


router = APIRouter(tags=["workspace documents"])
Database = Annotated[AsyncSession, Depends(get_database)]
DocumentPath = Annotated[DocumentIdentifier, Path()]
# WorkspaceAccess 同时支持 URL 与旧版请求头，因此在 OpenAPI 显式声明新版路径参数。
WORKSPACE_PATH = {"parameters": [{"name": "workspace_id", "in": "path", "required": True,
                                  "schema": {"type": "string"}}]}

# 获取工作区文档列表
@router.get("/workspace-documents", response_model=WorkspaceDocumentList, response_model_exclude_none=True)
# 兼容旧版路径参数
@router.get("/workspaces/{workspace_id}/documents", response_model=WorkspaceDocumentList,
            response_model_exclude_none=True, openapi_extra=WORKSPACE_PATH)
async def list_documents(workspace: WorkspaceAccess, db: Database):
    # 返回当前空间的资料列表及 PDF 处理状态。
    return {"items": await workspace_documents.list_documents(db, workspace.id)}

# 上传文档
@router.post("/workspace-documents", response_model=WorkspaceDocumentList, response_model_exclude_none=True)
@router.post("/workspaces/{workspace_id}/documents", response_model=WorkspaceDocumentList,
             response_model_exclude_none=True, openapi_extra=WORKSPACE_PATH)
async def upload_documents(payload: DocumentBatch, workspace: WorkspaceAccess, db: Database):
    # 批量保存当前空间上传的文本资料。
    try:
        items = await workspace_documents.merge_documents(db, workspace.id, payload.files)
    except workspace_documents.DocumentConflict as error:
        raise HTTPException(409, str(error)) from error
    await db.commit()
    return {"items": items}

# 获取文档详情
@router.get("/workspace-documents/{document_id:path}", response_model=WorkspaceDocumentDetail,
            response_model_exclude_none=True)
@router.get("/workspaces/{workspace_id}/documents/{document_id:path}",
            response_model=WorkspaceDocumentDetail, response_model_exclude_none=True, openapi_extra=WORKSPACE_PATH)
async def document_detail(document_id: DocumentPath, workspace: WorkspaceAccess, db: Database):
    # 返回指定空间资料的元数据和可预览正文。
    document = await workspace_documents.get_document(db, workspace.id, document_id)
    if document is None:
        raise HTTPException(404, "Document not found")
    return document

# 删除文档
@router.delete("/workspace-documents/{document_id:path}", status_code=204)
@router.delete("/workspaces/{workspace_id}/documents/{document_id:path}", status_code=204, openapi_extra=WORKSPACE_PATH)
async def delete_document(document_id: DocumentPath, workspace: WorkspaceAccess, db: Database):
    # 删除当前空间内指定资料及其关联。
    if not await workspace_documents.delete_document(db, workspace.id, document_id):
        raise HTTPException(404, "Document not found")
    await db.commit()
