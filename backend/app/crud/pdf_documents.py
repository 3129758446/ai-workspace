"""Persist PDF jobs in PostgreSQL and store original bytes outside the public tree."""

import asyncio
import json
import logging
import re
import subprocess
import sys
import time
from pathlib import Path
from uuid import uuid4

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ..models.workspace_document import WorkspaceDocument

PDF_MIME = "application/pdf"
PARSER_VERSION = 1
PDF_ID = re.compile(r"pdf-[a-f0-9]{32}")
log = logging.getLogger(__name__)

# 存储原始文件
def pdf_path(directory: Path, document_id: str) -> Path:
    # 根据服务端生成的文档 ID 构造 PDF 原件路径。
    # User-supplied file names never participate in disk path construction.
    if not PDF_ID.fullmatch(document_id):
        raise ValueError("Invalid PDF ID")
    return directory / (document_id + ".pdf")

# 删除原始文件
async def remove_original(directory: Path, document_id: str) -> bool:
    # 尝试移除磁盘上的 PDF 原件并返回清理结果。
    try:
        await asyncio.to_thread(pdf_path(directory, document_id).unlink, missing_ok=True)
    except OSError:
        log.info("PDF original could not be removed yet", exc_info=True)
        return False
    return True

# 解析原始文件
def parse_original(path: Path, expected_digest: str) -> dict:
    # 在独立进程中解析 PDF 原件并读取结构化结果。
    if not path.is_file():
        return {"error": "missing"}
    try:
        result = subprocess.run(
            [sys.executable, "-m", "app.ai_core.pdf", str(path), expected_digest],
            capture_output=True, check=True, timeout=45, cwd=Path(__file__).resolve().parents[2],
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return json.loads(result.stdout)
    except subprocess.TimeoutExpired:
        return {"error": "timeout"}
    except (subprocess.CalledProcessError, OSError, ValueError):
        return {"error": "invalid"}

# 处理下一个任务
async def process_next(sessions: async_sessionmaker[AsyncSession], directory: Path) -> bool:
    # 领取一项待处理或租约过期的 PDF 任务并保存解析结果。
    # A persisted lease lets a new worker recover interrupted work after a restart.
    async with sessions.begin() as db:
        doc = await db.scalar(select(WorkspaceDocument).where(or_(
            WorkspaceDocument.status == "pending",
            (WorkspaceDocument.status == "processing")
            & (WorkspaceDocument.content["pdf"]["leaseUntil"].as_float() < time.time()),
        )).order_by(WorkspaceDocument.created_at).limit(1).with_for_update(skip_locked=True))
        if doc is None:
            return False
        key = (doc.workspace_id, doc.id)
        digest = doc.content_hash
        attempt = uuid4().hex
        doc.status = "processing"
        doc.content = {"pdf": {"version": PARSER_VERSION, "attempt": attempt, "leaseUntil": time.time() + 120}}

    # 领取事务已经提交。解析时不占用连接，也不阻止用户删除该文件。
    result = await asyncio.to_thread(parse_original, pdf_path(directory, key[1]), digest)
    async with sessions.begin() as db:
        current = await db.get(WorkspaceDocument, key, with_for_update=True)
        # 重新读取当前任务，避免已过期的进程覆盖新一轮解析或复活已删除文件。
        if (current is None or current.status != "processing" or current.content_hash != digest
                or current.content["pdf"].get("attempt") != attempt):
            return True  # Later attempts and deletions take precedence.
        if "pages" in result:
            current.status = "ready"
            current.content = {"pdf": {"version": PARSER_VERSION, "pageCount": len(result["pages"])},
                               "pages": result["pages"]}
        else:
            current.status = "failed"
            current.content = {"pdf": {"version": PARSER_VERSION, "error": result["error"]}}
    return True

# 删除原始文件
async def clean_deleted_original(sessions: async_sessionmaker[AsyncSession], directory: Path) -> None:
    # 重试删除已标记移除的 PDF 原件，并记录清理结果。
    # Keep the deletion marker until disk removal succeeds, including across process restarts.
    async with sessions.begin() as db:
        next_attempt = WorkspaceDocument.content["pdfCleanupAt"].as_float()
        doc = await db.scalar(select(WorkspaceDocument).where(
            WorkspaceDocument.status == "deleted", next_attempt <= time.time(),
        ).order_by(next_attempt, WorkspaceDocument.created_at).limit(1).with_for_update(skip_locked=True))
        if doc is not None:
            doc.content = {} if await remove_original(directory, doc.id) else {"pdfCleanupAt": time.time() + 5}

# 运行PDF工作
async def run_pdf_worker(sessions: async_sessionmaker[AsyncSession], directory: Path) -> None:
    # 持续处理 PDF 解析队列并定期清理已删除的原件。
    while True:
        try:
            await clean_deleted_original(sessions, directory)
            if await process_next(sessions, directory):
                continue
        except Exception:
            log.exception("PDF queue processing failed")
        await asyncio.sleep(1)
