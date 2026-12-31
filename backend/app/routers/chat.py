import asyncio
import json
import logging
from contextlib import AsyncExitStack
from uuid import uuid4

import anyio
from fastapi import APIRouter, Request
from starlette.responses import JSONResponse, Response, StreamingResponse

from ..ai_core.chat import ChatFailure, ChatService
from ..ai_core.context import ContextNote, prepare_context
from ..config.access import WorkspaceAccess
from ..crud.conversations import ensure_workspace_conversation
from ..crud.workspace_content import load_notes
from ..schemas.chat import ChatRequest

# 路由
router = APIRouter(prefix="/chat", tags=["chat"])
logger = logging.getLogger("uvicorn.error")
RETRY_FIRST_DELTA_TIMEOUT = 10
# 错误，用于将异常映射到 HTTP 状态码。
STATUS_CODES = {
    "UNKNOWN_MODEL": 400, "UNSUPPORTED_IMAGE": 400, "MODEL_NOT_CONFIGURED": 503,
    "RATE_LIMITED": 429, "UPSTREAM_TIMEOUT": 504,
    "DOCUMENT_NOT_FOUND": 404, "DOCUMENT_CHANGED": 409,
    "CONVERSATION_NOT_FOUND": 404,
    "NOTE_NOT_FOUND": 404, "WORKSPACE_MISMATCH": 400, "QUESTION_TOO_LONG": 400,
    "EMBEDDINGS_NOT_CONFIGURED": 503, "VECTOR_STORE_NOT_READY": 503,
    "EMBEDDING_RATE_LIMITED": 429, "EMBEDDING_TIMEOUT": 504,
}


def error_payload(error: ChatFailure) -> dict:
    # 将聊天异常转换为对外响应所用的错误字段。
    return {"error": {"code": error.code, "message": str(error)}}


def sse(data: dict) -> str:
    # 将一段 JSON 数据编码为 SSE 数据帧。
    return f"data: {json.dumps(data, ensure_ascii=True)}\n\n"


class ChatResponse(StreamingResponse):
    """发送 SSE，监听客户端断连并负责关闭上游响应。"""

    def __init__(self, chunks, upstream: AsyncExitStack, request_id: str):
        # 初始化 SSE 响应并保存用于关闭上游连接的上下文栈。
        super().__init__(chunks, media_type="text/event-stream", headers={
            "Cache-Control": "no-cache", "X-Accel-Buffering": "no", "X-Request-ID": request_id,
        })
        self.upstream = upstream

    async def __call__(self, scope, receive, send):
        # 并行发送 SSE 和监听客户端断开，结束后关闭上游连接。
        # 等待上游片段时也要监听断连，让停止按钮及时取消生成。
        try:
            async with anyio.create_task_group() as group:
                async def watch():
                    # 监听浏览器断开连接并取消流式响应。
                    await self.listen_for_disconnect(receive)
                    group.cancel_scope.cancel()

                group.start_soon(watch)
                try:
                    await self.stream_response(send)
                except OSError:
                    pass  # The downstream socket closed during a write.
                finally:
                    group.cancel_scope.cancel()
        finally:
            with anyio.CancelScope(shield=True):
                await self.upstream.aclose()

# 模型列表
@router.get("/models")
async def models(request: Request, workspace: WorkspaceAccess):
    # 返回当前可用模型及文本和图片的默认模型。
    chat: ChatService = request.app.state.chat_service
    return {
        "items": [
            {"id": item.id, "label": item.label, "group": item.group, "supportsImages": item.supports_images}
            for item in chat.available_models()
        ],
        "defaults": chat.defaults(),
    }

# 等待客户端断连
async def wait_for_disconnect(request: Request):
    # 等待客户端断开连接的 ASGI 消息。
    while (await request.receive())["type"] != "http.disconnect":
        pass

# 聊天
@router.post("/completions")
async def complete(body: ChatRequest, request: Request, workspace: WorkspaceAccess):
    """响应头发送前返回 HTTP 错误，开始流式输出后通过 SSE 返回错误。"""
    chat: ChatService = request.app.state.chat_service # 聊天服务
    request_id = uuid4().hex    # 请求 ID
    upstream = AsyncExitStack() # 上游连接的退出栈

    # 准备上下文
    async def prepare_stream():
        """在发送 SSE 响应头之前完成授权、上下文装配和上游连接。"""
        if body.workspace_id is not None and body.workspace_id != workspace.id:
            raise ChatFailure("WORKSPACE_MISMATCH", "当前工作空间已变化，请确认资料后重试。")
        messages = [message.model_dump() for message in body.messages]
        chat.validate_request(body.model, messages)
        notes = []
        rag = None
        if body.conversation_id:
            # 先在当前空间核对会话和笔记，模型调用期间不持有该数据库事务。
            async with request.app.state.session_factory.begin() as db:
                if not await ensure_workspace_conversation(db, body.conversation_id, workspace.id):
                    raise ChatFailure("CONVERSATION_NOT_FOUND", "找不到该会话。")
                if body.note_ids:
                    rows = await load_notes(db, workspace.id, body.note_ids)
                    if {row.id for row in rows} != set(body.note_ids):
                        raise ChatFailure("NOTE_NOT_FOUND", "当前工作空间中找不到所选笔记。")
                    notes = [ContextNote(row.title, row.body) for row in rows]
            if body.resolved_context_mode != "off":
                rag = request.app.state.document_rag
        prepared = await prepare_context(
            messages, workspace_id=workspace.id, goal=workspace.learning_goal or "",
            description=workspace.description or "", mode=body.resolved_context_mode,
            document_ids=body.document_ids, notes=notes, rag=rag,
        )
        # 只有首个正文增量到达前才允许重试，已组装的上下文直接复用。
        try:
            stream = await upstream.enter_async_context(chat.stream(body.model, prepared.messages))
            first = await anext(stream)
        except ChatFailure as error:
            if error.retry_delay is None:
                raise
            closing = asyncio.create_task(upstream.aclose())
            try:
                await asyncio.shield(closing)
            except asyncio.CancelledError:
                await closing
                raise
            logger.info("Chat request %s retrying model %s after %s", request_id, body.model, error.code)
            await asyncio.sleep(error.retry_delay)
            try:
                async with asyncio.timeout(RETRY_FIRST_DELTA_TIMEOUT):
                    stream = await upstream.enter_async_context(chat.stream(body.model, prepared.messages))
                    first = await anext(stream)
            except TimeoutError:
                raise ChatFailure("UPSTREAM_TIMEOUT", "模型服务重试后仍未开始回复，请稍后再试。") from None
        return first, stream, prepared.sources

    # 准备上下文可能等待索引或上游连接，该阶段也需要响应浏览器取消。
    opening = asyncio.create_task(prepare_stream())
    disconnected = asyncio.create_task(wait_for_disconnect(request))
    response_owns_stream = False
    try:
        done, _ = await asyncio.wait({opening, disconnected}, return_when=asyncio.FIRST_COMPLETED)
        if disconnected in done:
            return Response(status_code=499)
        first, text_stream, sources = opening.result()

        async def chunks():
            # 将正文、来源和成功结束标记输出为 SSE 帧，并处理流式错误。
            try:
                yield sse({"choices": [{"delta": {"content": first}}]})
                async for text in text_stream:
                    yield sse({"choices": [{"delta": {"content": text}}]})
                if sources:
                    # 来源按模型收到的片段顺序发送，序号由实际加入上下文的片段决定。
                    yield sse({"sources": [{
                        "workspaceId": workspace.id,
                        "conversationId": body.conversation_id, 
                        "documentId": source.document_id,
                        "name": source.name, 
                        "chunk": source.chunk,
                        **({"page": source.page, 
                            "version": source.version,
                            "excerpt": source.excerpt}
                           if source.page is not None else {}),
                    } for source in sources]})
                yield "data: [DONE]\n\n"
            except ChatFailure as error:
                logger.info("Chat stream %s ended: %s", request_id, error.code)
                yield sse(error_payload(error))

        # 响应头
        response = ChatResponse(chunks(), upstream, request_id)
        # 路由返回后才开始发送正文，上游连接由响应对象接管。
        response_owns_stream = True
        return response
    except ChatFailure as error:
        logger.info("Chat request %s rejected: %s", request_id, error.code)
        return JSONResponse(
            error_payload(error), status_code=STATUS_CODES.get(error.code, 502),
            headers={"X-Request-ID": request_id},
        )
    finally:
        disconnected.cancel() # 响应头发送成功，取消等待取消。
        if not response_owns_stream:
            opening.cancel() # 响应头发送失败，取消准备上下文。
        with anyio.CancelScope(shield=True):    
            await asyncio.gather(opening, disconnected, return_exceptions=True)
            if not response_owns_stream:
                await upstream.aclose()
