import json
import logging

from fastapi import HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException


logger = logging.getLogger("uvicorn.error")
BODY_LIMIT = 20 * 1024 * 1024
CONVERSATION_ERRORS = {
    "id": "conversation.id must be a non-empty string.",
    "title": "conversation.title must be a string.",
    "createdAt": "conversation.createdAt must be a finite number.",
    "updatedAt": "conversation.updatedAt must be a finite number.",
    "draftInput": "conversation.draftInput must be a string.",
    "isPinned": "conversation.isPinned must be a boolean.",
    "pinnedAt": "conversation.pinnedAt must be null or a finite number.",
    "messages": "conversation.messages must be an array.",
    "chatHistory": "conversation.chatHistory must be an array.",
    "documentFiles": "conversation.documentFiles must be an array.",
}

# 响应快照
class SnapshotResponse(JSONResponse):
    def render(self, content) -> bytes:
        # 将会话快照编码为可往返读取的 ASCII JSON。
        # JavaScript can leave a lone surrogate when truncating an emoji.
        return json.dumps(content, ensure_ascii=True, allow_nan=False, separators=(",", ":")).encode(
            "ascii"
        )

# 持久化中间件
class PersistenceMiddleware:
    def __init__(self, app):
        # 保存由持久化中间件包装的 ASGI 应用。
        self.app = app

    async def __call__(self, scope, receive, send):
        # 保留会话路径的编码形式，并限制 HTTP 请求体大小。
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        raw_path = scope.get("raw_path", b"")
        if raw_path.startswith(b"/conversations/"):
            # Match the encoded segment before decoding it, as Express does for %2F.
            scope = {**scope, "path": raw_path.decode("ascii")}

        size = 0

        async def limited_receive():
            # 在读取请求体分片时累计字节数，超过上限则拒绝请求。
            nonlocal size
            message = await receive()
            size += len(message.get("body", b""))
            if size > BODY_LIMIT:
                raise HTTPException(413, "Request body too large.")
            return message

        await self.app(scope, limited_receive, send)

# 错误处理
def validation_message(request: Request, error: dict) -> str:
    # 根据请求路由和校验项生成对应的错误提示。
    if error["type"] == "json_invalid":
        return "Invalid JSON request body."
    if request.url.path.startswith("/chat/"):
        return "聊天请求无效，请检查模型、消息或图片格式。"
    if request.url.path == "/auth/password":
        return "密码格式无效，长度须为 8–128 个字符。"
    if request.url.path.startswith("/auth/"):
        return "登录信息无效，请检查账号与密码格式。"
    route_path = getattr(request.scope.get("route"), "path", "")
    if route_path.startswith("/workspaces/{workspace_id}/contents"):
        messages = {
            "title": "标题须为 1–200 个有效字符。",
            "body": "请输入有效的 Markdown 正文。",
            "kind": "内容类型须为笔记或成果。",
            "content_id": "内容标识无效。",
        }
        return messages.get(error["loc"][-1], "笔记或成果数据无效，请检查输入。")
    # 参数错误由实际路由决定。工作空间前缀下还有多个独立的业务资源。
    if route_path.startswith("/workspaces/{workspace_id}/pdfs"):
        return "PDF 请求无效，请检查文件名或文件标识。"
    if route_path.startswith(("/workspace-documents", "/workspaces/{workspace_id}/documents")):
        return "文档上传数据无效，请检查文件大小与正文。"
    if request.url.path == "/workspaces" or request.url.path.startswith("/workspaces/"):
        return "工作空间信息无效，请检查名称、学习目标或简介。"
    if request.url.path.startswith("/conversations/") and request.url.path.endswith("/documents"):
        return "文档上传数据无效，请检查文件大小与正文。"
    if request.url.path == "/tasks" or request.url.path.startswith("/tasks/"):
        messages = {
            "title": "任务名称须为 1–160 个字符。",
            "description": "任务说明须为有效文本，最多 2000 个字符。",
            "dueAt": "截止时间须包含时区。",
            "priority": "优先级无效。",
            "status": "任务状态无效。",
        }
        return messages.get(error["loc"][-1], "任务数据无效。")
    route = request.scope["route"].name
    if route == "rename":
        return "Request body must include a title string."
    if route == "pin":
        return "Request body must include a boolean isPinned."
    location = error["loc"]
    if len(location) >= 3 and location[:2] == ("body", "conversation"):
        return CONVERSATION_ERRORS.get(location[2], "Invalid conversation.")
    return "Request body must include a conversation object."

# 请求校验
async def validation_error(request: Request, exc: RequestValidationError):
    # 将请求校验失败转换为统一格式的 HTTP 400 响应。
    return JSONResponse({"error": validation_message(request, exc.errors()[0])}, status_code=400)

# 错误处理
async def request_error(request: Request, exc: StarletteHTTPException):
    # 将 HTTP 异常转换为统一的 JSON 响应，并保留原响应头。
    message = exc.detail
    if exc.status_code == 400 and message == "There was an error parsing the body":
        message = "Invalid JSON request body."
    return JSONResponse({"error": message}, status_code=exc.status_code, headers=exc.headers)

# 错误处理，
async def server_error(request: Request, exc: Exception):
    # 记录未处理的异常，并向客户端返回通用的 HTTP 500 响应。
    logger.error("Unhandled persistence error (%s %s)", request.method, request.scope.get("route"),
                 exc_info=exc)
    return JSONResponse({"error": "Internal server error"}, status_code=500)
