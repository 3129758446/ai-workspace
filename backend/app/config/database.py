from collections.abc import AsyncIterator

from fastapi import Request
from sqlalchemy import create_engine
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from .settings import Settings

# 数据库引擎
def make_engine(settings: Settings, **options):
    # 按数据库配置创建供迁移和导入使用的同步引擎。
    return create_engine(
        settings.database_url(),
        pool_pre_ping=True,
        hide_parameters=True,
        connect_args={"connect_timeout": 5},
        **options,
    )

# 数据库异步引擎
def make_async_engine(settings: Settings):
    # 创建供在线 API 使用的异步数据库引擎。
    return create_async_engine(
        settings.database_url(),
        pool_pre_ping=True,
        hide_parameters=True,
        connect_args={"connect_timeout": 5},
    )

# 获取数据库会话
async def get_database(request: Request) -> AsyncIterator[AsyncSession]:
    # 每个请求独立持有会话，退出时关闭会话并归还连接。
    async with request.app.state.session_factory() as session:
        yield session
