from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from ..config.auth import (
    SESSION_COOKIE,
    SESSION_LIFETIME,
    get_current_user,
    request_session_digest,
    require_trusted_origin,
)
from ..config.database import get_database
from ..crud import auth
from ..schemas.auth import Credentials, PasswordChange, UserItem, UserView

# 路由
router = APIRouter(prefix="/auth", tags=["auth"], dependencies=[Depends(require_trusted_origin)])

# 设置会话 Cookie
def set_session_cookie(request: Request, response: Response, token: str) -> None:
    # 将新签发的会话令牌写入浏览器 Cookie。
    response.set_cookie(
        SESSION_COOKIE, token, max_age=int(SESSION_LIFETIME.total_seconds()),
        httponly=True, secure=request.app.state.settings.session_cookie_secure, samesite="lax",
    )
    response.headers["Cache-Control"] = "no-store"

# 注册
@router.post("/register", response_model=UserItem, status_code=201)
async def register(body: Credentials, request: Request, response: Response, db: AsyncSession = Depends(get_database)):
    # 注册新账号并建立登录会话。
    async with db.begin():
        user = await auth.register_user(db, body)
        if user is None:
            raise HTTPException(409, "该用户名已被使用。")
        token = await auth.issue_session(db, user.id, request_session_digest(request))
    set_session_cookie(request, response, token)
    return {"user": user}

# 登录
@router.post("/login", response_model=UserItem)
async def login(body: Credentials, request: Request, response: Response, db: AsyncSession = Depends(get_database)):
    # 验证登录凭据并为当前浏览器签发会话。
    verified = await auth.authenticate_user(db, body)
    if verified is None:
        raise HTTPException(401, "用户名或密码错误。")
    user, password_hash = verified
    async with db.begin():
        account = await auth.lock_user_for_session_change(db, user.id)
        if account is None or account.password_hash != password_hash:
            raise HTTPException(401, "用户名或密码错误。")
        token = await auth.issue_session(db, user.id, request_session_digest(request))
    set_session_cookie(request, response, token)
    return {"user": user}


@router.patch("/password", status_code=204)
async def change_password(body: PasswordChange, request: Request, user: UserView = Depends(get_current_user),
                          db: AsyncSession = Depends(get_database)) -> Response:
    digest = request_session_digest(request)
    if digest is None:
        raise HTTPException(401, "请先登录。")
    verified = await auth.authenticate_user(db, Credentials(username=user.username, password=body.current_password))
    if verified is None or verified[0].id != user.id:
        raise HTTPException(403, "当前密码错误。")
    if body.current_password == body.new_password:
        raise HTTPException(400, "新密码须与当前密码不同。")
    new_hash = await auth.hash_password(body.new_password)
    async with db.begin():
        account = await auth.lock_user_for_session_change(db, user.id)
        if account is None or account.password_hash != verified[1]:
            raise HTTPException(401, "登录状态已变更，请重新登录。")
        token = await auth.replace_password(db, account, digest, new_hash)
        if token is None:
            raise HTTPException(401, "请先登录。")
    response = Response(status_code=204)
    set_session_cookie(request, response, token)
    return response

# 获取当前用户信息
@router.get("/me", response_model=UserItem)
async def me(response: Response, user: UserView = Depends(get_current_user)):
    # 返回当前登录用户的公开信息。
    response.headers["Cache-Control"] = "no-store"
    return {"user": user}

# 登出
@router.post("/logout", status_code=204)
async def logout(request: Request, db: AsyncSession = Depends(get_database)):
    # 撤销当前登录会话并清除浏览器 Cookie。
    digest = request_session_digest(request)
    if digest is not None:
        async with db.begin():
            await auth.revoke_session(db, digest)
    response = Response(status_code=204, headers={"Cache-Control": "no-store"})
    response.delete_cookie(
        SESSION_COOKIE, httponly=True, secure=request.app.state.settings.session_cookie_secure, samesite="lax",
    )
    return response
