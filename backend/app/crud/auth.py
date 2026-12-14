from datetime import UTC, datetime
from secrets import token_urlsafe
from uuid import uuid4

from anyio import CapacityLimiter, to_thread
from argon2 import PasswordHasher, Type
from argon2.exceptions import InvalidHashError, VerificationError
from sqlalchemy import delete, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..config.auth import SESSION_LIFETIME, session_digest
from ..models.user import User
from ..models.user_session import UserSession
from ..schemas.auth import Credentials, UserView


password_hasher = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=2, type=Type.ID)
password_workers = CapacityLimiter(4)

# 注册用户
async def register_user(db: AsyncSession, credentials: Credentials) -> UserView | None:
    # 为新账号计算密码哈希并创建用户，处理用户名冲突。
    password_hash = await to_thread.run_sync(
        password_hasher.hash, credentials.password.get_secret_value(), limiter=password_workers,
    )
    user_id = await db.scalar(insert(User).values(
        id=str(uuid4()), username=credentials.username, password_hash=password_hash,
    ).on_conflict_do_nothing(constraint="uq_users_username").returning(User.id))
    if user_id is not None:
        return UserView(id=user_id, username=credentials.username)
    return None

# 验证密码
def verify_password(password: str, password_hash: str | None) -> bool:
    # 校验密码与存储的哈希是否匹配。
    if password_hash is None:
        # Match the password work performed for a known account.
        password_hasher.hash(password)
        return False
    try:
        return password_hasher.verify(password_hash, password)
    except (InvalidHashError, VerificationError):
        return False

# 验证用户凭据
async def authenticate_user(db: AsyncSession, credentials: Credentials) -> UserView | None:
    # 查找有效账号并验证登录密码。
    # 读完账号即结束事务，密码校验期间不占用数据库连接。
    async with db.begin():
        row = (await db.execute(select(User.id, User.password_hash, User.enabled).where(
            User.username == credentials.username,
        ))).one_or_none()

    valid = await to_thread.run_sync(
        verify_password, credentials.password.get_secret_value(), row.password_hash if row else None,
        limiter=password_workers,
    )
    if row is not None and valid and row.enabled:
        return UserView(id=row.id, username=credentials.username)
    return None

async def issue_session(db: AsyncSession, user_id: str, previous_digest: str | None) -> str:
    """登录时轮换当前浏览器的会话，其他设备的有效会话可以继续使用。"""
    token = token_urlsafe(32)
    now = datetime.now(UTC)
    expired = (UserSession.user_id == user_id) & (UserSession.expires_at <= now)
    await db.execute(delete(UserSession).where(or_(expired, UserSession.token_digest == previous_digest)))
    db.add(UserSession(token_digest=session_digest(token), user_id=user_id, expires_at=now + SESSION_LIFETIME))
    return token

# 注销当前浏览器的会话，其他设备的有效会话可以继续使用。
async def revoke_session(db: AsyncSession, digest: str) -> None:
    # 删除指定摘要对应的服务端登录会话。
    await db.execute(delete(UserSession).where(UserSession.token_digest == digest))
