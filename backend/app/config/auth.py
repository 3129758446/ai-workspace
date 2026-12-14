import re
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from urllib.parse import urlsplit

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select

from ..models.user import User
from ..models.user_session import UserSession
from ..models.workspace import Workspace
from ..schemas.auth import UserView


SESSION_COOKIE = "ai_workspace_session"
SESSION_LIFETIME = timedelta(days=14)
WORKSPACE_ID_PATTERN = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")

# 获取令牌摘要。
def session_digest(token: str) -> str:
    # 对会话令牌生成用于存储和比对的 SHA-256 摘要。
    return sha256(token.encode("ascii")).hexdigest()

# 获取当前会话的令牌摘要。
def request_session_digest(request: Request) -> str | None:
    """请求携带原始令牌，数据库只查询令牌的摘要。"""
    token = request.cookies.get(SESSION_COOKIE, "")
    if re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        return session_digest(token)
    return None

async def require_trusted_origin(request: Request) -> None:
    """校验浏览器的写请求来源，以兼容同源代理及配置的前端地址。"""
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return

    origin = request.headers.get("origin")
    if origin is None:
        referer = request.headers.get("referer")
        if referer is not None:
            try:
                source = urlsplit(referer)
                origin = f"{source.scheme}://{source.netloc}"
            except ValueError:
                origin = "null"
        elif request.headers.get("sec-fetch-site") in {None, "same-origin", "none"}:
            return

    configured_origins = request.app.state.settings.cors_origins.split(",")
    trusted_origins = {value.strip() for value in configured_origins if value.strip()}
    trusted_origins.add(f"{request.url.scheme}://{request.url.netloc}")
    if origin is None or origin == "null" or origin not in trusted_origins:
        raise HTTPException(403, "请求来源不受信任。")

# 获取当前登录用户
async def get_current_user(request: Request) -> UserView:
    # 校验会话的有效期和账号状态，返回当前用户。
    digest = request_session_digest(request)
    if digest is not None:
        async with request.app.state.session_factory() as db:
            user = (await db.execute(
                select(User.id, User.username).join(UserSession, UserSession.user_id == User.id).where(
                    UserSession.token_digest == digest,
                    UserSession.expires_at > datetime.now(UTC),
                    User.enabled.is_(True),
                )
            )).one_or_none()
            if user is not None:
                return UserView(id=user.id, username=user.username)
    raise HTTPException(401, "请先登录。")

# 获取当前工作空间
async def get_current_workspace(request: Request, user: UserView = Depends(get_current_user)) -> Workspace:
    """资源路由只使用通过归属和归档检查的空间。"""
    path_id = request.path_params.get("workspace_id")
    header_id = request.headers.get("X-Workspace-Id")
    # 旧客户端通过请求头选空间。两种标识同时出现时必须一致。
    if path_id is not None and header_id is not None and header_id != path_id:
        raise HTTPException(400, "工作空间标识不一致。")
    workspace_id = path_id if path_id is not None else header_id
    if workspace_id is None:
        raise HTTPException(400, "请选择工作空间。")
    if WORKSPACE_ID_PATTERN.fullmatch(workspace_id):
        async with request.app.state.session_factory() as db:
            workspace = await db.scalar(select(Workspace).where(
                Workspace.id == workspace_id,
                Workspace.owner_id == user.id,
                Workspace.archived_at.is_(None),
            ))
            if workspace is not None:
                return workspace
    raise HTTPException(404, "找不到该工作空间。")
