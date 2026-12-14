import http.client
import json
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.cookies import SimpleCookie
from urllib.parse import quote, urlsplit
from uuid import uuid4


@unittest.skipUnless(os.getenv("TEST_API_URL"), "requires an isolated workspace API")
class ConversationAPI(unittest.TestCase):
    def test_tasks_lifecycle_and_legacy_import(self):
        # 验证任务的完整生命周期和旧任务导入。
        from datetime import UTC, datetime, timedelta

        due = datetime.now(UTC) + timedelta(hours=2)
        task = self.expect(201, "POST", "/tasks", {
            "title": "  办公待办  ", "description": "测试说明", "priority": "high",
            "dueAt": due.isoformat(),
        })["task"]
        path = "/tasks/" + quote(task["id"], safe="")
        self.addCleanup(self.call, "DELETE", path)
        self.assertEqual(task["title"], "办公待办")
        self.assertEqual(task["status"], "pending")
        self.assertTrue(task["createdAt"])
        self.assertEqual(task["createdAt"], task["updatedAt"])
        self.assertGreater(task["remainingSeconds"], 7000)
        self.assertIsNone(task["overdueSeconds"])
        self.assertFalse(task["overdue"])
        self.expect(400, "PATCH", path, {"dueAt": "2026-12-04T10:00:00"})
        self.expect(400, "POST", "/tasks", {"title": "  "})
        past = datetime.now(UTC) - timedelta(hours=1)
        task = self.expect(200, "PATCH", path, {"status": "in_progress", "dueAt": past.isoformat()})["task"]
        self.assertTrue(task["overdue"])
        self.assertEqual(task["remainingSeconds"], 0)
        self.assertGreaterEqual(task["overdueSeconds"], 3600)
        self.assertLess(task["overdueSeconds"], 3660)
        task = self.expect(200, "PATCH", path, {"status": "completed"})["task"]
        self.assertIsNotNone(task["completedAt"])
        self.assertIsNone(task["remainingSeconds"])
        self.assertIsNone(task["overdueSeconds"])
        self.assertFalse(task["overdue"])
        repeat = self.expect(200, "PATCH", path, {"status": "completed", "priority": "low"})["task"]
        self.assertEqual(repeat["completedAt"], task["completedAt"])
        reopened = self.expect(200, "PATCH", path, {"status": "pending", "dueAt": None})["task"]
        self.assertIsNone(reopened["completedAt"])
        self.assertIsNone(reopened["dueAt"])
        self.assertTrue(any(item["id"] == task["id"] for item in self.expect(200, "GET", "/tasks")["items"]))
        self.expect(204, "DELETE", path)
        self.expect(404, "PATCH", path, {"status": "completed"})

        timestamp = 1760000000000
        old_id = f"task-{timestamp}-{uuid4().hex}"
        old_path = "/tasks/" + quote(old_id, safe="")
        self.addCleanup(self.call, "DELETE", old_path)
        records = {"items": [{"id": old_id, "title": "来自浏览器", "completed": True}]}
        self.expect(204, "POST", "/tasks/import", records)
        self.expect(200, "PATCH", old_path, {"title": "后端已修改"})
        self.expect(204, "POST", "/tasks/import", records)
        imported = next(item for item in self.expect(200, "GET", "/tasks")["items"] if item["id"] == old_id)
        self.assertEqual(imported["title"], "后端已修改")
        self.assertEqual(imported["status"], "completed")
        self.assertEqual(datetime.fromisoformat(imported["createdAt"]).timestamp() * 1000, timestamp)
        self.assertIsNone(imported["completedAt"])

    def test_legacy_tasks_can_be_imported_into_distinct_spaces(self):
        # 验证不同工作空间可以各自导入相同 ID 的旧任务。
        first_scope = self.headers["X-Workspace-Id"]
        other = self.expect(201, "POST", "/workspaces", {"name": "Second import"})["workspace"]["id"]
        old_id = "task-1760000000000-" + uuid4().hex
        try:
            for scope, title in ((first_scope, "01"), (other, "02")):
                self.headers["X-Workspace-Id"] = scope
                data = {"items": [{"id": old_id, "title": title, "completed": False}]}
                self.expect(204, "POST", "/tasks/import", data)
                self.expect(204, "POST", "/tasks/import", data)
                tasks = self.expect(200, "GET", "/tasks")["items"]
                self.assertEqual([(task["id"], task["title"]) for task in tasks], [(old_id, title)])
        finally:
            self.headers["X-Workspace-Id"] = first_scope

    def test_document_catalog_and_source_conversations(self):
        # 验证文档目录及其来源会话的查询接口。
        other = self.id + "-other"
        other_path = "/conversations/" + quote(other, safe="")
        self.addCleanup(self.call, "DELETE", self.path)
        self.addCleanup(self.call, "DELETE", other_path)
        for identifier, path, title in ((self.id, self.path, "设计"), (other, other_path, "开发")):
            self.expect(204, "PUT", path, {"conversation": {
                "id": identifier, "title": title,
                "documentFiles": [{"id": "same-file", "name": title + ".md", "size": 9, "text": title + "\0正文"}],
            }})
        items = self.expect(200, "GET", "/documents")["items"]
        related = [item for item in items if item["conversationId"] in {self.id, other}]
        self.assertEqual({item["name"] for item in related}, {"设计.md", "开发.md"})
        self.assertTrue(all("text" not in item and item["size"] == 9 for item in related))
        preview = "/documents/detail?documentId=same-file&conversationId=" + quote(self.id, safe="")
        self.assertEqual(self.expect(200, "GET", preview), {"text": "设计\0正文"})
        self.expect(204, "PATCH", self.path, {"title": "更新后的来源"})
        items = self.expect(200, "GET", "/documents")["items"]
        self.assertEqual(next(item for item in items if item["conversationId"] == self.id)["conversationTitle"],
                         "更新后的来源")
        self.expect(204, "PUT", self.path, {"conversation": {"id": self.id}})
        self.assertEqual(self.expect(200, "GET", preview), {"text": "设计\0正文"})
        self.expect(204, "DELETE", self.path + "/messages")
        self.expect(404, "GET", preview)
        self.expect(204, "DELETE", other_path)
        items = self.expect(200, "GET", "/documents")["items"]
        self.assertFalse(any(item["conversationId"] in {self.id, other} for item in items))

    def setUp(self):
        # 准备测试账号和工作空间，并保存后续请求使用的认证状态。
        self.url = urlsplit(os.environ["TEST_API_URL"])
        self.id = "migration-test-" + str(uuid4())
        self.path = "/conversations/" + quote(self.id, safe="")
        self.headers = {}
        status, value, headers = self.call("POST", "/auth/register", {
            "username": "case-" + uuid4().hex, "password": uuid4().hex,
        })
        self.assertEqual(status, 201, value)
        cookie = SimpleCookie(headers["Set-Cookie"])
        self.headers["Cookie"] = f"ai_workspace_session={cookie['ai_workspace_session'].value}"
        workspace = self.expect(201, "POST", "/workspaces", {"name": "测试工作空间"})["workspace"]
        self.headers["X-Workspace-Id"] = workspace["id"]

    def call(self, method, path, body=None, headers=None):
        # 发送带空间和会话信息的测试 HTTP 请求。
        headers = {**self.headers, **(headers or {})}
        if isinstance(body, dict):
            headers["Content-Type"] = "application/json"
            body = json.dumps(body).encode()
        connection = http.client.HTTPConnection(self.url.hostname, self.url.port, timeout=15)
        try:
            connection.request(method, self.url.path.rstrip("/") + path, body, headers)
            response = connection.getresponse()
            raw = response.read()
            data = None
            if raw:
                content_type = response.headers.get("Content-Type", "")
                data = json.loads(raw) if content_type.startswith("application/json") else raw.decode()
            return response.status, data, response.headers
        finally:
            connection.close()

    def expect(self, status, method, path, body=None):
        # 断言响应状态码，并返回供测试检查的响应内容。
        actual, data, _ = self.call(method, path, body)
        self.assertEqual(actual, status, data)
        return data

    def test_health(self):
        # 验证健康检查接口可用。
        self.assertEqual(self.expect(200, "GET", "/health"), {"ok": True})

    def test_workspace_document_outlives_its_conversation(self):
        # 验证删除会话后仍可读取原有空间资料。
        other = self.expect(201, "POST", "/workspaces", {"name": "另一个工作空间"})["workspace"]["id"]
        file = {
            "id": f"file-{uuid4().hex}", "name": "学习资料.md", "text": "事务提交后数据才能持久化。",
            "size": 38, "type": "text/markdown", "extension": "md", "createdAt": 1,
        }
        self.expect(204, "PUT", self.path + "/documents", {"files": [file]})
        self.assertEqual(self.expect(200, "GET", self.path)["conversation"]["documentFiles"], [file])
        self.expect(204, "DELETE", self.path)
        path = "/workspace-documents/" + file["id"]
        self.assertEqual(self.expect(200, "GET", path)["text"], file["text"])
        self.assertEqual(self.call("GET", path, headers={"X-Workspace-Id": other})[0], 404)
        self.expect(204, "DELETE", path)
        self.expect(404, "GET", path)
        self.expect(409, "POST", "/workspace-documents", {"files": [file]})

    def test_create_replace_and_delete(self):
        # 验证会话的创建、覆盖更新与删除。
        self.addCleanup(self.call, "DELETE", self.path)
        draft = {"id": self.id, "title": "资料", "createdAt": 0, "updatedAt": 3.5,
                 "messages": [{"content": "测试"}], "uploadingImages": [{"runtime": True}]}
        result = self.expect(201, "POST", "/conversations", {"conversation": draft})
        conversation = result["conversation"]
        self.assertEqual(conversation["messages"], draft["messages"])
        self.assertEqual(conversation["draftInput"], "")
        self.assertEqual(conversation["createdAt"], 0)
        self.assertEqual(conversation["updatedAt"], 3.5)
        self.assertNotIn("uploadingImages", conversation)
        self.assertEqual(result["listItem"]["title"], "资料")
        self.assertEqual(self.expect(200, "GET", self.path)["conversation"], conversation)
        updated = self.expect(201, "POST", "/conversations",
                              {"conversation": {"id": self.id, "title": ""}})
        self.assertEqual(updated["conversation"]["createdAt"], 0)
        self.assertEqual(updated["listItem"]["title"], "新会话")
        self.assertIsNone(self.expect(204, "DELETE", self.path))
        self.assertEqual(self.expect(404, "GET", self.path), {"error": "Conversation not found"})
        self.assertEqual(self.expect(404, "DELETE", self.path), {"error": "Conversation not found"})

    def test_put_pin_rename_and_clear(self):
        # 验证会话置顶、重命名以及消息清空。
        self.addCleanup(self.call, "DELETE", self.path)
        draft = {"id": self.id, "title": "初始标题", "draftInput": "草稿",
                 "messages": [{"content": "甲"}], "chatHistory": [{"content": "乙"}],
                 "documentFiles": [{"content": "含空字节\u0000的文本"}], "updatedAt": 100}
        self.expect(204, "PUT", self.path, {"conversation": draft})
        self.expect(204, "PATCH", self.path + "/pin", {"isPinned": True, "pinnedAt": 500})
        detail = self.expect(200, "GET", self.path)["conversation"]
        self.assertEqual(detail["messages"], draft["messages"])
        self.assertEqual(detail["updatedAt"], 100)
        with ThreadPoolExecutor(max_workers=2) as pool:
            save = pool.submit(self.expect, 204, "PUT", self.path,
                               {"conversation": {**draft, "isPinned": False, "pinnedAt": None}})
            pin = pool.submit(self.expect, 204, "PATCH", self.path + "/pin",
                              {"isPinned": True, "pinnedAt": 700})
            save.result()
            pin.result()
        self.expect(204, "PATCH", self.path, {"title": "  新标题  "})
        self.expect(204, "PATCH", self.path, {"title": "  "})
        detail = self.expect(200, "GET", self.path)["conversation"]
        self.assertEqual(detail["title"], "新标题")
        self.assertTrue(detail["isPinned"])
        self.assertEqual(detail["pinnedAt"], 700)
        self.assertEqual(detail["documentFiles"], draft["documentFiles"])
        items = self.expect(200, "GET", "/conversation-list")["items"]
        item = next(item for item in items if item["id"] == self.id)
        self.assertEqual(item["pinnedAt"], 700)
        self.assertNotIn("messages", item)
        self.expect(204, "DELETE", self.path + "/messages")
        detail = self.expect(200, "GET", self.path)["conversation"]
        self.assertEqual([detail[key] for key in ("messages", "chatHistory", "documentFiles")],
                         [[], [], []])
        self.assertEqual(detail["draftInput"], "")
        self.assertEqual(detail["title"], "新标题")
        self.expect(204, "PATCH", self.path + "/pin", {"isPinned": False, "pinnedAt": None})
        self.assertIsNone(self.expect(200, "GET", self.path)["conversation"]["pinnedAt"])

    def test_list_order_and_encoded_id(self):
        # 验证会话列表排序和编码 ID 的访问。
        ids = [self.id + "/资料", self.id + "-second", self.id + "-third"]
        for index, conversation_id in enumerate(ids):
            path = "/conversations/" + quote(conversation_id, safe="")
            self.addCleanup(self.call, "DELETE", path)
            self.expect(204, "PUT", path, {"conversation": {
                "id": conversation_id, "updatedAt": 100 - index,
            }})
        self.expect(204, "PATCH", "/conversations/" + quote(ids[0], safe="") + "/pin",
                    {"isPinned": True, "pinnedAt": 100})
        self.expect(204, "PATCH", "/conversations/" + ids[2] + "/pin",
                    {"isPinned": True, "pinnedAt": 200})
        items = self.expect(200, "GET", "/conversation-list")["items"]
        self.assertEqual([item["id"] for item in items if item["id"] in ids],
                         [ids[2], ids[0], ids[1]])

    def test_utf16_truncated_strings_round_trip(self):
        # 验证被截断的 UTF-16 字符串可随快照往返保存。
        self.addCleanup(self.call, "DELETE", self.path)
        title = "Emoji title \ud83d"
        documents = [{"content": "\udf89"}]
        draft = {"id": self.id, "title": title, "documentFiles": documents}
        self.expect(201, "POST", "/conversations", {"conversation": draft})
        self.assertEqual(self.expect(200, "GET", self.path)["conversation"]["documentFiles"],
                         documents)
        items = self.expect(200, "GET", "/conversation-list")["items"]
        self.assertEqual(next(item["title"] for item in items if item["id"] == self.id), title)

    def test_request_validation_and_missing_conversations(self):
        # 验证无效请求和不存在的会话返回预期错误。
        for path, method, body, error in [
            ("/conversations", "POST", {}, "Request body must include a conversation object."),
            ("/conversations", "POST", {"conversation": {"id": " "}},
             "conversation.id must be a non-empty string."),
            (self.path, "PUT", {"conversation": {"id": "different"}},
             "URL id and body conversation.id must match."),
            (self.path, "PUT", {"conversation": {"id": self.id, "messages": None}},
             "conversation.messages must be an array."),
            (self.path, "PUT", {"conversation": {"id": self.id, "updatedAt": True}},
             "conversation.updatedAt must be a finite number."),
            (self.path, "PATCH", {"title": 1}, "Request body must include a title string."),
            (self.path + "/pin", "PATCH", {"isPinned": False},
             "pinnedAt must be null when not pinned."),
            (self.path + "/pin", "PATCH", {"isPinned": True, "pinnedAt": "7"},
             "pinnedAt must be a finite number when pinned."),
        ]:
            with self.subTest(error=error):
                self.assertEqual(self.expect(400, method, path, body), {"error": error})
        headers = {"Content-Type": "application/json"}
        self.assertEqual(self.call("POST", "/conversations", b"{", headers)[:2],
                         (400, {"error": "Invalid JSON request body."}))
        oversized = b" " * (20 * 1024 * 1024 + 1)
        self.assertEqual(self.call("POST", "/conversations", oversized, headers)[:2],
                         (413, {"error": "Request body too large."}))
        self.expect(404, "PATCH", self.path, {"title": "missing"})
        self.expect(404, "DELETE", self.path + "/messages")

    def test_cors_for_local_vite(self):
        # 验证本地 Vite 开发地址的跨域响应。
        origin = "http://localhost:5173"
        status, _, headers = self.call("OPTIONS", self.path, headers={
            "Origin": origin, "Access-Control-Request-Method": "PUT",
            "Access-Control-Request-Headers": "Content-Type",
        })
        self.assertEqual(status, 200)
        self.assertEqual(headers["Access-Control-Allow-Origin"], origin)
        self.assertEqual(headers["Access-Control-Allow-Credentials"], "true")
