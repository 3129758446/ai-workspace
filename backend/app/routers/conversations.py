from urllib.parse import unquote

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.convertors import StringConvertor, register_url_convertor

from ..config.access import WorkspaceAccess
from ..config.database import get_database
from ..crud import conversations, workspace_documents
from ..schemas.conversation import ConversationRequest, FiniteNumber, PinRequest, RenameRequest
from ..schemas.document import DocumentBatch

# 兼容旧接口
class EncodedId(StringConvertor):
    def convert(self, value: str) -> str:
        # 将 URL 编码的会话 ID 解码为实际标识。
        return unquote(value)


register_url_convertor("encoded_id", EncodedId())
router = APIRouter()
NOT_FOUND = "Conversation not found"
FINITE_NUMBER = TypeAdapter(FiniteNumber)


@router.get("/health")
async def health():
    # 返回服务存活状态。
    return {"ok": True}

# 获取会话列表
@router.get("/conversation-list")
async def list_conversations(workspace: WorkspaceAccess, db: AsyncSession = Depends(get_database)):
    # 返回已授权工作空间的会话侧栏列表。
    return {"items": await conversations.list_conversations(db, workspace.id)}

# 获取工作区会话列表
@router.get("/workspaces/{workspace_id}/conversations")
async def list_workspace_conversations(workspace_id: str, workspace: WorkspaceAccess,
                                       db: AsyncSession = Depends(get_database)):
    # 通过带空间 ID 的接口返回已授权空间的会话列表。
    # OpenAPI 声明路径参数，实际查询只使用通过归属和归档校验的空间。
    return await list_conversations(workspace, db)


# 创建会话
@router.post("/conversations", status_code=201)
async def create(body: ConversationRequest, workspace: WorkspaceAccess, db: AsyncSession = Depends(get_database)):
    # 在当前空间创建会话并返回创建结果。
    async with db.begin():
        try:
            conversation = await conversations.upsert_conversation(db, body.conversation, workspace.id, preserve_pin=False)
        except workspace_documents.DocumentConflict as error:
            raise HTTPException(409, str(error)) from None
        if conversation is None:
            raise HTTPException(404, NOT_FOUND)
        return {
            "conversation": await conversations.get_conversation(db, conversation.id, workspace.id),
            "listItem": conversations.list_item(conversation),
        }

# 获取会话详情
@router.get("/conversations/{conversation_id:encoded_id}")
async def detail(conversation_id: str, workspace: WorkspaceAccess, db: AsyncSession = Depends(get_database)):
    # 返回当前空间内指定会话的完整快照。
    conversation = await conversations.get_conversation(db, conversation_id, workspace.id)
    if conversation is None:
        raise HTTPException(404, NOT_FOUND)
    return {"conversation": conversation}

# 更新会话
@router.put("/conversations/{conversation_id:encoded_id}", status_code=204)
async def save(
    conversation_id: str, body: ConversationRequest, workspace: WorkspaceAccess, db: AsyncSession = Depends(get_database),
):
    # 创建或覆盖当前工作空间内指定会话的快照。
    if conversation_id != body.conversation.id:
        raise HTTPException(400, "URL id and body conversation.id must match.")
    async with db.begin():
        try:
            conversation = await conversations.upsert_conversation(db, body.conversation, workspace.id, preserve_pin=True)
        except workspace_documents.DocumentConflict as error:
            raise HTTPException(409, str(error)) from None
        if conversation is None:
            raise HTTPException(404, NOT_FOUND)
    return Response(status_code=204)

# 重命名会话
@router.patch("/conversations/{conversation_id:encoded_id}", status_code=204)
async def rename(
    conversation_id: str, body: RenameRequest, workspace: WorkspaceAccess, db: AsyncSession = Depends(get_database),
):
    # 更新当前空间中指定会话的标题。
    async with db.begin():
        if not await conversations.rename_conversation(db, conversation_id, workspace.id, body.title):
            raise HTTPException(404, NOT_FOUND)
    return Response(status_code=204)

# 附加文档到会话中
@router.put("/conversations/{conversation_id:encoded_id}/documents", status_code=204)
async def save_documents(conversation_id: str, body: DocumentBatch, workspace: WorkspaceAccess,
                         db: AsyncSession = Depends(get_database)):
    # 批量保存上传的资料并建立当前会话的附件关联。
    if not conversation_id.strip() or "\0" in conversation_id or len(conversation_id) > 200:
        raise HTTPException(400, "会话 ID 无效。")
    async with db.begin():
        if not await conversations.ensure_workspace_conversation(db, conversation_id, workspace.id, lock=True):
            raise HTTPException(404, NOT_FOUND)
        try:
            await workspace_documents.merge_documents(db, workspace.id, body.files)
        except workspace_documents.DocumentConflict as error:
            raise HTTPException(409, str(error)) from None
        await workspace_documents.attach_documents(db, workspace.id, conversation_id, [file.id for file in body.files])
    return Response(status_code=204)

# 置会话置顶
@router.patch("/conversations/{conversation_id:encoded_id}/pin", status_code=204)
async def pin(conversation_id: str, body: PinRequest, workspace: WorkspaceAccess,
              db: AsyncSession = Depends(get_database)):
    # 设置或取消当前空间内指定会话的置顶状态。
    if body.isPinned:
        try:
            pinned_at = FINITE_NUMBER.validate_python(body.pinnedAt)
        except ValidationError:
            raise HTTPException(400, "pinnedAt must be a finite number when pinned.") from None
    else:
        # 旧接口要求取消置顶时显式传 null，遗漏字段也视为无效请求。
        if body.pinnedAt is not None or "pinnedAt" not in body.model_fields_set:
            raise HTTPException(400, "pinnedAt must be null when not pinned.")
        pinned_at = None
    async with db.begin():
        if not await conversations.update_conversation(
            db, conversation_id, workspace.id, is_pinned=body.isPinned, pinned_at=pinned_at,
        ):
            raise HTTPException(404, NOT_FOUND)
    return Response(status_code=204)

# 清空会话消息
@router.delete("/conversations/{conversation_id:encoded_id}/messages", status_code=204)
async def clear_messages(conversation_id: str, workspace: WorkspaceAccess, db: AsyncSession = Depends(get_database)):
    # 清空当前空间中指定会话的消息。
    async with db.begin():
        if not await conversations.clear_messages(db, conversation_id, workspace.id):
            raise HTTPException(404, NOT_FOUND)
    return Response(status_code=204)

# 删除会话
@router.delete("/conversations/{conversation_id:encoded_id}", status_code=204)
async def remove(conversation_id: str, workspace: WorkspaceAccess, db: AsyncSession = Depends(get_database)):
    # 删除当前空间内指定的会话。
    async with db.begin():
        if not await conversations.delete_conversation(db, conversation_id, workspace.id):
            raise HTTPException(404, NOT_FOUND)
    return Response(status_code=204)
