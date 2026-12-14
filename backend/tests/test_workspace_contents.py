import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import httpx
from pydantic import ValidationError
from starlette.requests import Request

from app.http import validation_message

from app.main import create_app
from app.schemas.workspace_content import ContentRequest, ContentUpdate


class WorkspaceContentRouteTests(unittest.TestCase):
    def test_empty_content_is_rejected_without_stripping_markdown(self):
        # 验证空正文被拒绝，且有效 Markdown 原样保留。
        for body in ("", " \n\t"):
            with self.assertRaises(ValidationError):
                ContentRequest(kind="note", title="笔记", body=body)
            with self.assertRaises(ValidationError):
                ContentUpdate(body=body)
        markdown = "  - 条目\n"
        self.assertEqual(ContentUpdate(body=markdown).body, markdown)

    def test_document_and_pdf_validation_identify_the_target_resource(self):
        # 验证资料与 PDF 请求校验能识别具体目标资源。
        for route, message in (
            ("/workspaces/{workspace_id}/documents", "文档上传数据无效"),
            ("/workspaces/{workspace_id}/pdfs", "PDF"),
        ):
            request = Request({"type": "http", "path": route, "headers": [], "route": SimpleNamespace(path=route)})
            error = {"type": "missing", "loc": ("query", "name")}
            with self.subTest(route=route):
                self.assertIn(message, validation_message(request, error))

    def test_content_routes_are_exposed(self):
        # 验证笔记与成果的接口已注册。
        with patch.dict(os.environ, {"POSTGRES_PASSWORD": "unused"}):
            paths = create_app().openapi()["paths"]
        content = paths["/workspaces/{workspace_id}/contents"]
        item = paths["/workspaces/{workspace_id}/contents/{content_id}"]
        for resource, methods in ((content, ["get", "post"]), (item, ["get", "patch", "delete"])):
            for method in methods:
                parameters = resource[method]["parameters"]
                self.assertTrue(any(p["name"] == "workspace_id" and p["in"] == "path" for p in parameters))

    def test_document_routes_declare_workspace_path(self):
        # 验证资料路由声明了工作空间路径参数。
        with patch.dict(os.environ, {"POSTGRES_PASSWORD": "unused"}):
            paths = create_app().openapi()["paths"]
        for suffix, methods in (("", ("get", "post")), ("/{document_id}", ("get", "delete"))):
            resource = paths[f"/workspaces/{{workspace_id}}/documents{suffix}"]
            for method in methods:
                self.assertTrue(any(p["name"] == "workspace_id" and p["in"] == "path"
                                    for p in resource[method]["parameters"]))


@unittest.skipUnless(os.environ.get("TEST_API_URL"), "requires a running workspace API")
class WorkspaceContentTests(unittest.TestCase):
    def test_content_stays_readable_after_sources_are_deleted(self):
        # 验证删除来源后，已保存的内容正文仍可读取。
        with httpx.Client(base_url=os.environ["TEST_API_URL"]) as client:
            registration = client.post("/auth/register", json={
                "username": "contents-" + uuid4().hex, "password": "example-passphrase-2026",
            })
            self.assertEqual(registration.status_code, 201)
            workspace = client.post("/workspaces", json={"name": "Notes"}).json()["workspace"]["id"]
            other_workspace = client.post("/workspaces", json={"name": "Other"}).json()["workspace"]["id"]
            contents_path = f"/workspaces/{workspace}/contents"
            documents_path = f"/workspaces/{workspace}/documents"
            scope = {"X-Workspace-Id": workspace}
            document_id = uuid4().hex
            conversation_id = uuid4().hex
            upload = client.post(documents_path, json={"files": [{
                "id": document_id, "name": "guide.md", "size": 7, "type": "text/plain",
                "extension": "md", "text": "# Guide", "createdAt": 1,
            }]})
            self.assertEqual(upload.status_code, 200)
            self.assertEqual(client.get(f"{documents_path}/{document_id}").json()["text"], "# Guide")
            self.assertEqual(client.get(f"/workspaces/{other_workspace}/documents/{document_id}").status_code, 404)
            self.assertEqual(client.get(documents_path, headers={"X-Workspace-Id": other_workspace}).status_code, 400)
            self.assertEqual(client.get("/workspace-documents", headers=scope).json(),
                             client.get(documents_path).json())
            conversation = client.put(f"/conversations/{conversation_id}", headers=scope, json={
                "conversation": {"id": conversation_id, "messages": [], "chatHistory": [], "draftInput": ""},
            })
            self.assertEqual(conversation.status_code, 204)
            payload = {
                "kind": "artifact", "title": "Summary", "body": "# Findings\n",
                "conversationId": conversation_id, "messageId": "pending-autosave",
                "sources": [{"documentId": document_id, "chunk": 0}],
            }
            other_path = f"/workspaces/{other_workspace}/contents"
            self.assertEqual(client.post(other_path, json=payload).status_code, 404)
            self.assertEqual(client.post(other_path, json={
                "kind": "artifact", "title": "Other", "body": "Other content", "sources": payload["sources"],
            }).status_code, 404)
            self.assertEqual(client.post(contents_path, json=payload, headers={
                "Origin": "https://untrusted.example",
            }).status_code, 403)
            self.assertEqual(client.get(contents_path, headers={
                "X-Workspace-Id": other_workspace,
            }).status_code, 400)
            created = client.post(contents_path, json=payload)
            self.assertEqual(created.status_code, 201)
            content = created.json()["content"]
            path = f"{contents_path}/{content['id']}"
            self.assertEqual(content["sources"], [{
                "documentId": document_id, "name": "guide.md", "chunk": 0, "available": True,
            }])
            self.assertEqual(content["messageId"], "pending-autosave")
            self.assertTrue(content["conversationAvailable"])
            self.assertEqual(client.get(contents_path, params={"kind": "note"}).json()["items"], [])
            self.assertEqual(client.get(f"{other_path}/{content['id']}").status_code, 404)
            self.assertEqual(client.patch(path, json={"kind": "note"}).status_code, 400)
            self.assertEqual(client.patch(path, json={"body": "\x00"}).status_code, 400)
            self.assertEqual(client.patch(path, content=b'{"body":"\\ud800"}', headers={
                "Content-Type": "application/json",
            }).status_code, 400)
            updated = client.patch(path, json={"body": "Edited with Markdown\n"})
            self.assertEqual(updated.status_code, 200)
            self.assertEqual(updated.json()["content"]["title"], content["title"])
            self.assertEqual(client.delete(f"/conversations/{conversation_id}", headers=scope).status_code, 204)
            self.assertEqual(client.delete(f"{documents_path}/{document_id}").status_code, 204)
            saved = client.get(path).json()["content"]
            self.assertEqual(saved["body"], "Edited with Markdown\n")
            self.assertFalse(saved["conversationAvailable"])
            self.assertEqual(saved["sources"], [{
                "documentId": document_id, "name": "guide.md", "chunk": 0, "available": False,
            }])
            replacement = client.post("/workspace-documents", headers=scope, json={"files": [{
                "id": document_id, "name": "guide.md", "size": 7, "type": "text/plain",
                "extension": "md", "text": "# Other", "createdAt": 2,
            }]})
            self.assertEqual(replacement.status_code, 409)
            replacement = client.post("/workspace-documents", headers=scope, json={"files": [{
                "id": "replacement-" + uuid4().hex, "name": "guide.md", "size": 7, "type": "text/plain",
                "extension": "md", "text": "# Other", "createdAt": 2,
            }]})
            self.assertEqual(replacement.status_code, 200)
            self.assertEqual(client.get(path).json()["content"]["sources"], saved["sources"])
            late_save = client.post(contents_path, json={
                "kind": "note", "title": "晚些保存", "body": "原回答",
                "sources": [{"documentId": document_id, "chunk": 0, "name": "guide.md"}],
            })
            self.assertEqual(late_save.status_code, 201, late_save.text)
            self.assertEqual(late_save.json()["content"]["sources"], saved["sources"])
            self.assertEqual(client.delete(path).status_code, 204)
            self.assertEqual(client.get(path).status_code, 404)
