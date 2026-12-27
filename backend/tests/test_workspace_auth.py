import os
import unittest
from unittest.mock import patch
from uuid import uuid4

import httpx
from fastapi import FastAPI, Request

from app.config.auth import get_current_user, require_trusted_origin
from app.config.database import get_database
from app.config.settings import Settings
from app.models.workspace import Workspace
from app.routers.conversations import router as conversations_router
from app.schemas.auth import UserView


class OriginPolicyTests(unittest.IsolatedAsyncioTestCase):
    async def test_origin_checks_browser_mutations_and_admits_cli(self):
        # 验证浏览器写请求的来源校验及命令行访问行为。
        app = FastAPI()
        app.state.settings = Settings(postgres_password="unused", cors_origins="https://workspace.example")

        @app.post("/mutate")
        async def mutate(request: Request):
            # 返回用于验证来源校验的测试写接口响应。
            await require_trusted_origin(request)
            return {"ok": True}

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            for headers, status in [
                ({}, 200),
                ({"Origin": "http://testserver", "Sec-Fetch-Site": "same-origin"}, 200),
                ({"Origin": "https://workspace.example"}, 200),
                ({"Origin": "https://workspace.example.invalid"}, 403),
                ({"Origin": "http://invalid.example"}, 403),
                ({"Origin": "null", "Referer": "http://testserver/account"}, 403),
                ({"Sec-Fetch-Site": "cross-site"}, 403),
                ({"Sec-Fetch-Site": "same-site"}, 403),
                ({"Referer": "http://invalid.example/account"}, 403),
            ]:
                with self.subTest(headers=headers):
                    self.assertEqual((await client.post("/mutate", headers=headers)).status_code, status)


class WorkspaceConversationRouteTests(unittest.IsolatedAsyncioTestCase):
    async def test_workspace_path_and_legacy_header_list_the_same_conversations(self):
        # 验证空间路径和兼容请求头可读取同一份会话列表。
        app = FastAPI()
        app.include_router(conversations_router)
        workspace_id = str(uuid4())
        user = UserView(id=str(uuid4()), username="owner")
        # 将固定的测试用户作为当前登录用户。
        app.dependency_overrides[get_current_user] = lambda: user
        # 为已模拟数据访问的路由提供空的数据库依赖。
        app.dependency_overrides[get_database] = lambda: None

        class WorkspaceSession:
            async def __aenter__(self):
                # 为测试路由提供模拟的异步数据库会话。
                return self

            async def __aexit__(self, exc_type, exc, tb):
                # 结束模拟数据库会话的异步上下文。
                return False

            async def scalar(self, query):
                # 返回用于工作空间授权的固定查询结果。
                return Workspace(id=workspace_id)

        app.state.session_factory = WorkspaceSession
        items = [{"id": "test-conversation", "title": "Example"}]
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            with patch("app.crud.conversations.list_conversations", return_value=items) as list_conversations:
                path = f"/workspaces/{workspace_id}/conversations"
                canonical = await client.get(path)
                legacy = await client.get("/conversation-list", headers={"X-Workspace-Id": workspace_id})
                self.assertEqual(canonical.status_code, 200, canonical.text)
                self.assertEqual(canonical.json(), legacy.json())
                self.assertEqual(canonical.json(), {"items": items})
                self.assertEqual((await client.get(path, headers={"X-Workspace-Id": str(uuid4())})).status_code, 400)
                self.assertEqual(list_conversations.await_count, 2)
                list_conversations.assert_awaited_with(None, workspace_id)


@unittest.skipUnless(os.environ.get("TEST_API_URL"), "requires a running workspace API")
class WorkspaceAuthTests(unittest.TestCase):
    def test_password_change_requires_current_credentials_and_rotates_sessions(self):
        username = "password-change-" + uuid4().hex
        old_password = "old-example-passphrase"
        new_password = "new-example-passphrase"
        credentials = {"username": username, "password": old_password}
        change = {"currentPassword": old_password, "newPassword": new_password}
        base_url = os.environ["TEST_API_URL"]
        with httpx.Client(base_url=base_url) as browser, httpx.Client(base_url=base_url) as other:
            self.assertEqual(browser.patch("/auth/password", json=change).status_code, 401)
            registered = browser.post("/auth/register", json=credentials)
            self.assertEqual(registered.status_code, 201, registered.text)
            previous_token = browser.cookies.get("ai_workspace_session")
            self.assertEqual(other.post("/auth/login", json=credentials).status_code, 200)
            self.assertEqual(browser.patch("/auth/password", json={
                **change, "currentPassword": "incorrect-password",
            }).status_code, 403)
            self.assertEqual(browser.patch("/auth/password", json={
                **change, "newPassword": "short",
            }).status_code, 400)
            self.assertEqual(browser.patch("/auth/password", json=change, headers={
                "Origin": "https://untrusted.example",
            }).status_code, 403)
            self.assertEqual(other.get("/auth/me").status_code, 200)
            changed = browser.patch("/auth/password", json=change)
            self.assertEqual(changed.status_code, 204, changed.text)
            self.assertNotEqual(browser.cookies.get("ai_workspace_session"), previous_token)
            self.assertEqual(browser.get("/auth/me").json(), registered.json())
            self.assertEqual(other.get("/auth/me").status_code, 401)
            self.assertEqual(other.get("/auth/me", headers={
                "Cookie": f"ai_workspace_session={previous_token}",
            }).status_code, 401)
            self.assertEqual(other.post("/auth/login", json=credentials).status_code, 401)
            self.assertEqual(other.post("/auth/login", json={
                "username": username, "password": new_password,
            }).status_code, 200)

    def test_cookie_revocation_workspace_scope_and_archive(self):
        # 验证登录会话撤销、空间隔离和归档后的访问行为。
        base_url = os.environ["TEST_API_URL"]
        password = "example-passphrase-2026"
        username = "identity-" + uuid4().hex
        with httpx.Client(base_url=base_url) as owner, httpx.Client(base_url=base_url) as other:
            self.assertEqual(owner.get("/auth/me").status_code, 401)
            self.assertEqual(owner.get("/workspaces").status_code, 401)
            registration = owner.post("/auth/register", json={"username": username, "password": password})
            self.assertEqual(registration.status_code, 201, registration.text)
            self.assertIn("httponly", registration.headers["set-cookie"].lower())
            self.assertEqual(owner.get("/auth/me").json(), registration.json())
            self.assertEqual(other.post("/auth/register", json={
                "username": username.upper(), "password": password,
            }).status_code, 409)
            self.assertEqual(other.post("/auth/register", json={
                "username": username + "-other", "password": password,
            }).status_code, 201)
            creation = owner.post("/workspaces", json={"name": "Research", "learningGoal": "Practice"})
            self.assertEqual(creation.status_code, 201, creation.text)
            workspace = creation.json()["workspace"]
            scope = {"X-Workspace-Id": workspace["id"]}
            self.assertEqual(workspace["learningGoal"], "Practice")
            self.assertEqual(other.get("/workspaces").json()["items"], [])
            workspace_path = "/workspaces/" + workspace["id"]
            self.assertEqual(other.patch(workspace_path, json={"name": "Foreign"}).status_code, 404)
            self.assertEqual(other.get("/conversation-list", headers=scope).status_code, 404)
            self.assertEqual(owner.get("/conversation-list", headers=scope).status_code, 200)
            conversation_path = workspace_path + "/conversations"
            self.assertEqual(other.get(conversation_path).status_code, 404)
            self.assertEqual(owner.get(conversation_path).status_code, 200)
            archive = owner.patch(workspace_path, json={"archived": True})
            self.assertEqual(archive.status_code, 200, archive.text)
            self.assertIsNotNone(archive.json()["workspace"]["archivedAt"])
            self.assertEqual(owner.get("/conversation-list", headers=scope).status_code, 404)
            self.assertEqual(owner.get(conversation_path).status_code, 404)
            self.assertEqual(owner.patch(workspace_path, json={"archived": False}).status_code, 200)
            self.assertEqual(owner.get("/conversation-list", headers=scope).status_code, 200)
            self.assertEqual(owner.get(conversation_path).status_code, 200)
            cookie = registration.headers["set-cookie"].split(";", 1)[0]
            self.assertEqual(owner.post("/auth/logout").status_code, 204)
            self.assertEqual(owner.get("/auth/me", headers={"Cookie": cookie}).status_code, 401)
            self.assertEqual(owner.post("/auth/login", json={
                "username": username.upper(), "password": password,
            }).status_code, 200)
