import hashlib
import os
import sys
import tempfile
import time
import unittest
from contextlib import asynccontextmanager
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
from fastapi import HTTPException
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from app.ai_core.pdf import PdfProblem, extract_pages
from app.ai_core.rag import DocumentRag, SourceDocument, pdf_passages
from app.crud.pdf_documents import PARSER_VERSION, pdf_path, process_next
from app.routers.pdfs import pdf_original
from app.schemas.workspace_content import ContentRequest


CLUE = "The launch approval code is AURORA-739."


def make_pdf(*pages: str, password: str | None = None) -> bytes:
    # 用给定页文本生成 PDF 测试样本。
    writer = PdfWriter()
    for text in pages:
        page = writer.add_blank_page(width=595, height=842)
        font = DictionaryObject({NameObject("/Type"): NameObject("/Font"),
                                 NameObject("/Subtype"): NameObject("/Type1"),
                                 NameObject("/BaseFont"): NameObject("/Helvetica")})
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): font}),
        })
        stream = DecodedStreamObject()
        lines = ["BT /F1 12 Tf 60 780 Td 15 TL"]
        for line in text.splitlines():
            escaped = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
            lines.append(f"({escaped}) Tj T*")
        stream.set_data((" ".join(lines) + " ET").encode("ascii"))
        page[NameObject("/Contents")] = stream
    if password:
        writer.encrypt(password)
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


class PdfParsingTests(unittest.TestCase):
    def test_physical_page_offsets_and_readable_failures(self):
        # 验证 PDF 解析保留物理页及偏移，并返回可识别的失败信息。
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "sample.pdf"
            original = make_pdf("Page one", "", CLUE)
            path.write_bytes(original)
            pages = extract_pages(path, hashlib.sha256(original).hexdigest())
            self.assertEqual(pages, ["Page one", "", CLUE])
            passages = pdf_passages(SourceDocument("id", "sample.pdf", "", tuple(pages)))
            self.assertEqual([(chunk.page, chunk.offset) for chunk in passages], [(1, 0), (3, 0)])
            for sample, code in ((make_pdf(""), "no_text"), (make_pdf("text", password="secret"), "encrypted"),
                                 (make_pdf(*([""] * 101)), "page_limit")):
                path.write_bytes(sample)
                with self.subTest(code=code), self.assertRaisesRegex(PdfProblem, code):
                    extract_pages(path)


class PdfBoundaryTests(unittest.IsolatedAsyncioTestCase):
    async def test_pdf_queue_rejects_mismatched_restored_bytes(self):
        # 模拟恢复后原件与记录不匹配，确认解析不会发布错误的文本。
        row = SimpleNamespace(
            workspace_id="space", id="pdf-" + "b" * 32, status="pending",
            content_hash=hashlib.sha256(make_pdf("Original version")).hexdigest(),
        )
        db = SimpleNamespace(scalar=AsyncMock(return_value=row), get=AsyncMock(return_value=row))

        @asynccontextmanager
        async def transaction():
            # 让领取和写回事务访问同一条内存记录。
            yield db

        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            pdf_path(directory, row.id).write_bytes(make_pdf("Bytes differ after a restore"))
            self.assertTrue(await process_next(SimpleNamespace(begin=transaction), directory))

        self.assertEqual(row.status, "failed")
        self.assertEqual(row.content, {"pdf": {"version": PARSER_VERSION, "error": "version_mismatch"}})

    async def test_many_sparse_pages_produce_a_savable_answer(self):
        # 验证含大量稀疏页的资料可以生成可保存的回答。
        pages = tuple(f"Line on printed page {index}." for index in range(1, 101))
        docs = [SourceDocument(str(index), f"{index}.pdf", "\n\n".join(pages), pages, str(index) * 64, 1)
                for index in (1, 2)]
        repository = SimpleNamespace(load=AsyncMock(return_value=docs))
        reply = await DocumentRag(repository, None).prepare("space", ("1", "2"),
            [{"role": "user", "content": "Compare the text of these PDFs."}], max_evidence_bytes=18000)
        payload = ContentRequest(kind="artifact", title="Result", body="Completed reply", sources=[
            {"documentId": source.document_id, "chunk": source.chunk, "name": source.name, "page": source.page,
             "version": source.version, "excerpt": source.excerpt} for source in reply.sources
        ])
        self.assertEqual(len(payload.sources), 100)
        self.assertEqual({(item.documentId, item.page) for item in payload.sources if item.page == 100},
                         {("1", 100), ("2", 100)})

    async def test_requested_pdf_page_survives_evidence_selection(self):
        # 验证指定的 PDF 物理页会保留在最终证据中。
        pages = tuple(f"Line on printed page {index}." for index in range(1, 101))
        docs = [SourceDocument(str(index), f"{index}.pdf", "\n\n".join(pages), pages, str(index) * 64, 1)
                for index in (1, 2)]
        repository = SimpleNamespace(load=AsyncMock(return_value=docs))
        for question in ("Compare page 2 in both PDFs.", "对比两份资料的第 2 页。"):
            response = await DocumentRag(repository, None).prepare("space", ("1", "2"),
                [{"role": "user", "content": question}], max_evidence_bytes=18000)
            self.assertEqual({(item.document_id, item.page) for item in response.sources}, {("1", 2), ("2", 2)})

    async def test_original_rejects_mismatched_restored_bytes(self):
        # 验证恢复后字节内容与指纹不符的 PDF 原件会被拒绝。
        identifier = "pdf-" + "a" * 32
        version = hashlib.sha256(make_pdf("Original version")).hexdigest()
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            (directory / (identifier + ".pdf")).write_bytes(make_pdf("Bytes differ after a restore"))
            settings = SimpleNamespace(pdf_storage_dir=directory)
            request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(settings=settings)))
            row = SimpleNamespace(status="ready", content={"pdf": {}}, content_hash=version)
            db = SimpleNamespace(get=AsyncMock(return_value=row))
            with self.assertRaises(HTTPException) as caught:
                await pdf_original("space", identifier, request, SimpleNamespace(id="space"), db, version)
            self.assertEqual(caught.exception.status_code, 409)


@unittest.skipUnless(os.getenv("TEST_API_URL"), "requires an isolated workspace API")
class PdfApiTests(unittest.TestCase):
    @unittest.skipUnless(os.getenv("PDF_STORAGE_DIR"), "requires isolated PDF storage")
    def test_deleted_original_is_removed_after_a_windows_file_lock_releases(self):
        # 验证 Windows 文件锁释放后，后台任务会清理已删除的原件。
        with httpx.Client(base_url=os.environ["TEST_API_URL"]) as client:
            client.post("/auth/register", json={
                "username": "pdf-delete-" + uuid4().hex, "password": "isolated-test-password",
            }).raise_for_status()
            scope = client.post("/workspaces", json={"name": "PDF cleanup"}).json()["workspace"]["id"]
            upload = client.post(f"/workspaces/{scope}/pdfs", params={"name": "cleanup.pdf"},
                content=make_pdf("Temporary PDF"), headers={"Content-Type": "application/pdf"})
            upload.raise_for_status()
            identifier = upload.json()["id"]
            self.wait_for(client, scope, identifier, "ready")
            path = Path(os.environ["PDF_STORAGE_DIR"]) / (identifier + ".pdf")
            with path.open("rb"):
                deleted = client.delete(f"/workspaces/{scope}/documents/{identifier}")
                self.assertEqual(deleted.status_code, 204, deleted.text)
                self.assertEqual(client.get(f"/workspaces/{scope}/pdfs/{identifier}/original").status_code, 404)
                if sys.platform == "win32":
                    time.sleep(1.5)  # Keep the file locked through the first cleanup tick.
                    self.assertTrue(path.is_file())
            deadline = time.monotonic() + 12
            while path.exists() and time.monotonic() < deadline:
                time.sleep(.2)
            self.assertFalse(path.exists(), "PDF cleanup did not retry")

    @staticmethod
    def wait_for(client, scope, identifier, status):
        # 轮询测试条件，直到满足条件或等待超时。
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            response = client.get(f"/workspaces/{scope}/documents")
            response.raise_for_status()
            row = next((item for item in response.json()["items"] if item["id"] == identifier), {})
            if row.get("status") == status:
                return row
            time.sleep(.2)
        raise AssertionError(f"Expected {status}; got {row}")

    def test_upload_retry_version_permissions_and_saved_source(self):
        # 验证 PDF 上传、解析重试、原件授权和成果来源。
        with httpx.Client(base_url=os.environ["TEST_API_URL"]) as client:
            client.post("/auth/register", json={
                "username": "pdf-" + uuid4().hex, "password": "isolated-test-password",
            }).raise_for_status()
            scope = client.post("/workspaces", json={"name": "PDF review"}).json()["workspace"]["id"]
            foreign_scope = client.post("/workspaces", json={"name": "Other"}).json()["workspace"]["id"]
            path = f"/workspaces/{scope}/pdfs"
            headers = {"Content-Type": "application/pdf"}
            bad = client.post(path, params={"name": "fake.pdf"}, content=b"not PDF", headers=headers)
            self.assertEqual(bad.status_code, 415, bad.text)
            original = make_pdf("Intro", "", CLUE)
            upload = client.post(path, params={"name": "review.pdf"}, content=original, headers=headers)
            self.assertEqual(upload.status_code, 202, upload.text)
            identifier = upload.json()["id"]
            ready = self.wait_for(client, scope, identifier, "ready")
            self.assertEqual(ready["pageCount"], 3)
            version = hashlib.sha256(original).hexdigest()
            original_path = f"{path}/{identifier}/original"
            self.assertEqual(client.get(original_path, params={"version": version}).content, original)
            self.assertEqual(client.get(original_path, params={"version": "0" * 64}).status_code, 404)
            self.assertEqual(client.get(f"/workspaces/{foreign_scope}/pdfs/{identifier}/original").status_code, 404)
            with httpx.Client(base_url=os.environ["TEST_API_URL"]) as anonymous:
                self.assertEqual(anonymous.get(original_path).status_code, 401)

            contents = f"/workspaces/{scope}/contents"
            payload = {"kind": "artifact", "title": "Verified PDF", "body": "Approval notes",
                       "sources": [{"documentId": identifier, "page": 2, "chunk": 2, "version": version}]}
            self.assertEqual(client.post(contents, json=payload).status_code, 404)
            payload["sources"][0]["page"] = 3
            saved = client.post(contents, json=payload)
            self.assertEqual(saved.status_code, 201, saved.text)
            content = saved.json()["content"]
            self.assertEqual(content["sources"][0]["excerpt"], CLUE)
            self.assertEqual(content["sources"][0]["page"], 3)
            self.assertEqual(client.delete(f"/workspaces/{scope}/documents/{identifier}").status_code, 204)
            self.assertEqual(client.get(original_path).status_code, 404)
            persisted = client.get(f"{contents}/{content['id']}").json()["content"]
            self.assertFalse(persisted["sources"][0]["available"])
            self.assertEqual(persisted["sources"][0]["page"], 3)
            self.assertEqual(persisted["body"], "Approval notes")

            empty = client.post(path, params={"name": "blank.pdf"}, content=make_pdf(""), headers=headers)
            failed_id = empty.json()["id"]
            self.assertEqual(self.wait_for(client, scope, failed_id, "failed")["error"], "no_text")
            self.assertEqual(client.post(f"{path}/{failed_id}/retry").json()["status"], "pending")
            self.assertEqual(self.wait_for(client, scope, failed_id, "failed")["error"], "no_text")
