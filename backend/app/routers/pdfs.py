from asyncio import to_thread
from hashlib import sha256
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from ..ai_core.pdf import MAX_PDF_BYTES
from ..config.access import WorkspaceAccess
from ..config.database import get_database
from ..crud.pdf_documents import PARSER_VERSION, PDF_MIME, pdf_path, remove_original
from ..models.workspace_document import WorkspaceDocument
from ..schemas.chat import DocumentIdentifier
from ..crud.conversations import now_ms

router = APIRouter(prefix="/workspaces/{workspace_id}/pdfs", tags=["workspace PDF"])
Database = Annotated[AsyncSession, Depends(get_database)]

# 上传 PDF
@router.post("", status_code=202)
async def upload_pdf(
    workspace_id: str, request: Request, workspace: WorkspaceAccess, db: Database,
    name: Annotated[str, Query(min_length=5, max_length=255)],
):
    # 接收 PDF 原件，并为当前空间创建待解析的资料记录。
    # 查询参数只用于显示，磁盘文件名由服务端生成的文档 ID 决定。
    name = name.strip()
    if (not name.lower().endswith(".pdf") or any(ord(char) < 32 for char in name)
            or request.headers.get("content-type", "").partition(";")[0].strip().lower() != PDF_MIME):
        raise HTTPException(415, "请选择 PDF 文件。")

    # Limit the bytes actually received; clients may omit Content-Length.
    content = bytearray()
    async for part in request.stream():
        if len(content) + len(part) > MAX_PDF_BYTES:
            raise HTTPException(413, "PDF 文件不能超过 15 MB。")
        content.extend(part)
    if not content.startswith(b"%PDF-"):
        raise HTTPException(415, "文件内容不是 PDF。")

    document_id = "pdf-" + uuid4().hex
    directory = request.app.state.settings.pdf_storage_dir.resolve()
    path = pdf_path(directory, document_id)
    row = WorkspaceDocument(
        workspace_id=workspace.id, id=document_id, name=name, size=len(content),
        type=PDF_MIME, created_at=now_ms(), content_hash=sha256(content).hexdigest(),
        status="pending", content={"pdf": {"version": PARSER_VERSION}},
    )
    # 原件写完后才发布 pending 记录，避免后台领取到尚未写完的文件。
    try:
        await to_thread(directory.mkdir, parents=True, exist_ok=True)
        await to_thread(path.write_bytes, content)
        db.add(row)
        await db.commit()
    except Exception:
        await remove_original(directory, document_id)
        raise
    return {"id": document_id, "status": "pending"}

# 获取 PDF 记录
async def get_pdf(db: AsyncSession, scope: str, identifier: str, *, lock: bool = False) -> WorkspaceDocument:
    # 读取指定空间的有效 PDF 记录，必要时锁定该行。
    row = await db.get(WorkspaceDocument, (scope, identifier), with_for_update=lock)
    if row is None or row.status == "deleted" or "pdf" not in row.content:
        raise HTTPException(404, "找不到 PDF 文件。")
    return row


# 重试 PDF 解析
@router.post("/{document_id}/retry", status_code=202)
async def retry_pdf(workspace_id: str, document_id: DocumentIdentifier, workspace: WorkspaceAccess, db: Database):
    # 将解析失败的 PDF 重新加入处理队列。
    row = await get_pdf(db, workspace.id, document_id, lock=True)
    if row.status == "failed":
        row.status = "pending"
        row.content = {"pdf": {"version": PARSER_VERSION}}
    status = row.status
    await db.commit()
    return {"id": document_id, "status": status}

# 获取 PDF 原件
@router.get("/{document_id}/original", response_class=Response)
async def pdf_original(
    workspace_id: str, document_id: DocumentIdentifier, request: Request, workspace: WorkspaceAccess,
    db: Database, version: Annotated[str | None, Query(pattern="^[a-f0-9]{64}$")] = None,
):
    # 校验空间归属、版本和文件指纹后返回 PDF 原件。
    row = await get_pdf(db, workspace.id, document_id)
    if version is not None and row.content_hash != version:
        raise HTTPException(404, "来源文件版本已不可用。")
    if row.status != "ready":
        raise HTTPException(409, "PDF 暂不可预览。")
    path = pdf_path(request.app.state.settings.pdf_storage_dir.resolve(), document_id)
    try:
        content = await to_thread(path.read_bytes)
    except FileNotFoundError:
        raise HTTPException(404, "找不到 PDF 原文件。") from None
    # 数据库和原件目录可能来自不同的备份，读取时核对实际文件而不只比对 URL 参数。
    if sha256(content).hexdigest() != row.content_hash:
        raise HTTPException(409, "PDF 原件与记录的版本不一致。")
    return Response(content, media_type=PDF_MIME, headers={
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": 'attachment; filename="document.pdf"',
    })
