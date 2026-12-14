import asyncio
from contextlib import asynccontextmanager, suppress

import httpx

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker
from starlette.exceptions import HTTPException as StarletteHTTPException

from .config.database import make_async_engine
from .ai_core.chat import ChatService
from .ai_core.embeddings import DEFAULT_EMBEDDING_URL, DashScopeEmbeddings
from .ai_core.rag import DocumentRag
from .crud.document_chunks import PgDocumentRepository
from .crud.pdf_documents import run_pdf_worker
from .config.settings import Settings
from .http import PersistenceMiddleware, SnapshotResponse, request_error, server_error, validation_error
from .routers.conversations import router
from .routers.chat import router as chat_router
from .routers.documents import router as documents_router
from .routers.tasks import router as tasks_router
from .routers.auth import router as auth_router
from .routers.workspaces import router as workspaces_router
from .routers.workspace_documents import router as workspace_documents_router
from .routers.workspace_content import router as workspace_content_router
from .routers.pdfs import router as pdf_router


def create_app() -> FastAPI:
    """装配 HTTP 应用。数据库连接和后台任务由 lifespan 按进程管理。"""
    settings = Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        # 在应用启动时建立数据库、模型客户端和 PDF worker，退出时释放资源。
        engine = make_async_engine(settings)
        try:
            # 启动时检查数据库连接，避免服务启动成功后请求才发现连接配置有误。
            async with engine.connect() as connection:
                await connection.execute(text("SELECT 1"))
            app.state.session_factory = async_sessionmaker(engine)
            # 模型与 Embedding 共用进程内客户端，避免每次流式请求重建连接池。
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(60, connect=10),
                follow_redirects=False,
            ) as client:
                app.state.chat_service = ChatService(client, {
                    "dashscope": settings.dashscope_api_key.get_secret_value(),
                    "deepseek": settings.deepseek_api_key.get_secret_value(),
                })
                embedding = DashScopeEmbeddings(
                    client,
                    settings.dashscope_embedding_api_key.get_secret_value()
                    or settings.dashscope_api_key.get_secret_value(),
                    settings.embedding_model,
                    DEFAULT_EMBEDDING_URL,
                )
                app.state.document_rag = DocumentRag(
                    PgDocumentRepository(app.state.session_factory, embedding.model),
                    embedding,
                    settings.embedding_max_distance,
                )
                worker = asyncio.create_task(run_pdf_worker(app.state.session_factory, settings.pdf_storage_dir.resolve()))
                try:
                    yield
                finally:
                    worker.cancel()
                    with suppress(asyncio.CancelledError):
                        await worker
        finally:
            await engine.dispose()

    app = FastAPI(
        title="ai-workspace",
        lifespan=lifespan,
        default_response_class=SnapshotResponse,
        exception_handlers={
            RequestValidationError: validation_error,
            StarletteHTTPException: request_error,
            Exception: server_error,
        },
    )
    app.state.settings = settings
    app.add_middleware(PersistenceMiddleware)
    app.add_middleware(
        CORSMiddleware,
        # Cookie 鉴权只允许显式配置的前端来源。
        allow_origins=[origin for entry in settings.cors_origins.split(",")
                       if (origin := entry.strip()) and origin != "*"],
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Content-Type", "X-Workspace-Id"],
    )
    app.include_router(router)
    app.include_router(documents_router)
    app.include_router(tasks_router)
    app.include_router(chat_router)
    app.include_router(auth_router)
    app.include_router(workspaces_router)
    app.include_router(workspace_documents_router)
    app.include_router(workspace_content_router)
    app.include_router(pdf_router)
    return app
