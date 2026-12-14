from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config.access import WorkspaceAccess
from ..config.database import get_database
from ..crud import documents, workspace_documents
from ..models.conversation import Conversation


router = APIRouter(prefix="/documents", tags=["documents"])

# 获取文档列表
@router.get("")
async def list_documents(workspace: WorkspaceAccess, db: AsyncSession = Depends(get_database)):
    # 返回当前工作空间的旧会话附件列表。
    return {"items": await documents.list_documents(db, workspace.id)}

# 获取文档详情
@router.get("/detail")
async def document_detail(
    workspace: WorkspaceAccess,
    conversation_id: str = Query(..., alias="conversationId", pattern=r"^[^\x00]+$"),
    document_id: str = Query(..., alias="documentId", pattern=r"^[^\x00]+$"),
    db: AsyncSession = Depends(get_database),
):
    # 校验来源会话归属后，返回指定旧附件的正文。
    owner = await db.scalar(select(Conversation.id).where(
        Conversation.id == conversation_id, Conversation.workspace_id == workspace.id,
    ))
    if owner is None:
        raise HTTPException(404, "Document not found")
    document = await documents.get_document(db, conversation_id, document_id)
    if document is None:
        document = await workspace_documents.get_document(db, workspace.id, document_id)
    if document is None:
        raise HTTPException(404, "Document not found")
    return document
