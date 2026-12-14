import asyncio
import json
import os
import sys
import unittest
from uuid import uuid4

import httpx
from pydantic import ValidationError

from app.ai_core.chat import ChatFailure, ChatService
from app.ai_core.context import NOTE_BYTES, WORKSPACE_BYTES, ContextNote, context_blocks, prepare_context, recent_messages
from app.ai_core.rag import Citation, PreparedChat
from app.schemas.chat import ChatRequest


MESSAGES = [{"role": "user", "content": "请解释登录会话。"}]


class Retrieval:
    def __init__(self):
        # 初始化模拟检索对象，用于记录实际传入的参数。
        self.calls = []

    async def prepare(self, workspace_id, document_ids, messages, *, max_evidence_bytes):
        # 记录检索调用，并返回固定的问答上下文。
        self.calls.append((workspace_id, document_ids, max_evidence_bytes))
        return PreparedChat(messages, [Citation(workspace_id, "guide", "设计说明.md", 1)])


class ContextTests(unittest.IsolatedAsyncioTestCase):
    async def test_off_keeps_the_workspace_goal_without_querying_or_sending_notes(self):
        # 验证关闭资料模式保留空间目标，并跳过笔记和文档。
        retrieval = Retrieval()
        result = await prepare_context(
            MESSAGES, workspace_id="space", goal="学习 FastAPI", description="", mode="off",
            document_ids=None, notes=[ContextNote("私人笔记", "不应进入上下文")], rag=retrieval,
        )
        self.assertEqual(retrieval.calls, [])
        self.assertFalse(result.sources)
        self.assertIn("学习 FastAPI", result.messages[-1]["content"])
        self.assertIn(MESSAGES[0]["content"], result.messages[-1]["content"])
        self.assertNotIn("私人笔记", result.messages[-1]["content"])

    async def test_selected_without_documents_uses_only_the_selected_note(self):
        # 验证仅选择笔记时不会自动检索文档。
        retrieval = Retrieval()
        result = await prepare_context(
            MESSAGES, workspace_id="space", goal="", description="", mode="selected", document_ids=None,
            notes=[ContextNote("待确认", "14 天后过期")], rag=retrieval,
        )
        self.assertEqual(retrieval.calls, [])
        self.assertIn("14 天后过期", result.messages[-1]["content"])

    async def test_selected_document_ids_are_forwarded_within_the_current_workspace(self):
        # 验证所选文档 ID 会传给当前工作空间的检索服务。
        retrieval = Retrieval()
        result = await prepare_context(
            MESSAGES, workspace_id="space", goal="", description="", mode="selected", document_ids=("guide",),
            notes=[], rag=retrieval,
        )
        self.assertEqual(retrieval.calls[0][:2], ("space", ("guide",)))
        self.assertEqual(result.sources[0].document_id, "guide")

    def test_budget_keeps_recent_turn_and_current_image(self):
        # 验证裁剪历史时保留最近一轮消息和本轮图片。
        latest = {"role": "user", "content": [
            {"type": "text", "text": "看图"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,A"}},
        ]}
        history = [
            {"role": "user", "content": "长" * 3500},
            {"role": "assistant", "content": "请确认"},
            {"role": "user", "content": "最近问题"},
            {"role": "assistant", "content": "最近回答"},
        ]
        self.assertEqual(recent_messages([*history, latest]), [*history[2:], latest])
        with self.assertRaisesRegex(ChatFailure, "本轮文字太长"):
            recent_messages([{"role": "user", "content": "长" * 6000}])

    def test_request_rejects_conflicting_modes_and_preserves_legacy_selection(self):
        # 验证冲突的资料选择被拒绝，且旧版选择方式仍可用。
        base = {"model": "qwen3.7-plus", "messages": MESSAGES, "conversationId": "chat"}
        selected = ChatRequest.model_validate({**base, "documentIds": ["guide"]})
        self.assertEqual(selected.resolved_context_mode, "selected")
        selected_note = ChatRequest.model_validate({**base, "noteIds": ["note"]})
        self.assertEqual(selected_note.resolved_context_mode, "selected")
        for invalid in (
            {"contextMode": "off", "noteIds": ["note"]},
            {"contextMode": "selected"},
            {"contextMode": "auto", "documentIds": ["guide"]},
            {"documentIds": ["bad\ud800id"]},
            {"noteIds": ["bad\udfffid"]},
            {"noteIds": ["note"], "messages": [{"role": "assistant", "content": "历史回复"}]},
            {"messages": [{"role": "user", "content": "bad\ud800text"}]},
            {"messages": [{"role": "user", "content": [{"type": "text", "text": "bad\udffftext"}]}]},
        ):
            with self.assertRaises(ValidationError):
                ChatRequest.model_validate({**base, **invalid})

    def test_context_budget_counts_serialized_notes_and_workspace_background(self):
        # 验证上下文预算计入序列化后的笔记和工作空间背景。
        escaped = '"\\\n\r\t' * 2000
        expected = '"' + "\\"
        background, notes = context_blocks(escaped, escaped, [ContextNote("笔记", escaped)] * 12).split("\n\n")
        self.assertLessEqual(len(background.encode("utf-8")), WORKSPACE_BYTES)
        self.assertLessEqual(len(notes.encode("utf-8")), NOTE_BYTES)
        self.assertIn(expected, json.loads(background.split("：", 1)[1])["学习目标"])
        entries = json.loads(notes.split("\n", 1)[1])
        self.assertEqual(len(entries), 12)
        self.assertTrue(all(note["原文"].startswith(expected) for note in entries))


@unittest.skipUnless(os.getenv("TEST_VECTOR_DB") == "1", "requires an isolated PostgreSQL database")
class WorkspaceContextHttpTests(unittest.TestCase):
    def test_modes_and_saved_artifact_keep_the_selected_evidence(self):
        # 验证不同资料模式的证据选择，以及成果保存后的来源信息。
        async def exercise():
            # 使用隔离数据库执行资料问答和成果保存流程。
            from app.main import create_app

            prompts = []
            def provider(request):
                # 记录发给模型的上下文，并返回固定的模拟回复。
                messages = json.loads(request.content)["messages"]
                prompts.append(messages)
                reply = "参见片段 [1]。" if "[1]" in messages[-1]["content"] else "请继续。"
                return httpx.Response(200, json={"choices": [{"message": {"content": reply}}]})

            app = create_app()
            async with app.router.lifespan_context(app), httpx.AsyncClient(
                transport=httpx.MockTransport(provider),
            ) as upstream, httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="https://test",
            ) as browser:
                app.state.chat_service = ChatService(upstream, {"dashscope": "fake"})
                result = await browser.post("/auth/register", json={
                    "username": "context-" + uuid4().hex, "password": uuid4().hex,
                })
                self.assertEqual(result.status_code, 201, result.text)
                workspace = (await browser.post("/workspaces", json={
                    "name": "技术学习", "learningGoal": "只核对技术事实",
                })).json()["workspace"]["id"]
                other = (await browser.post("/workspaces", json={"name": "另一个空间"})).json()["workspace"]["id"]
                headers = {"X-Workspace-Id": workspace}
                content_url = "/workspaces/" + workspace + "/contents"

                def upload(id, text):
                    # 构造用于上传测试资料的请求数据。
                    return {"id": id, "name": id + ".md", "size": 20, "type": "text/markdown",
                            "extension": "md", "createdAt": 1, "text": text}

                uploaded = await browser.post("/workspace-documents", headers=headers, json={"files": [
                    upload("guide", "本空间的已确认事实"),
                    upload("unselected", "仅在自动模式中使用"),
                ]})
                self.assertEqual(uploaded.status_code, 200, uploaded.text)
                note = await browser.post(content_url, headers=headers, json={
                    "kind": "note", "title": "复习笔记", "body": "已确认运行版本。",
                })
                self.assertEqual(note.status_code, 201, note.text)
                note_id = note.json()["content"]["id"]
                history = [
                    {"role": "user", "content": "此前讨论了测试环境。"},
                    {"role": "assistant", "content": "使用隔离数据库。"},
                ]
                base = {"model": "qwen3.7-plus", "workspaceId": workspace,
                        "conversationId": "context-test-" + uuid4().hex,
                        "messages": [*history, {"role": "user", "content": "请总结资料"}]}

                returned_sources = []
                for mode, selection in (
                    ("off", {}), ("selected", {"documentIds": ["guide"], "noteIds": [note_id]}),
                    ("selected", {"noteIds": [note_id]}), ("auto", {}), (None, {"noteIds": [note_id]}),
                ):
                    response = await browser.post("/chat/completions", headers=headers, json={
                        **base, **selection, "contextMode": mode,
                    })
                    self.assertEqual(response.status_code, 200, response.text)
                    self.assertTrue(response.text.rstrip().endswith("[DONE]"))
                    events = [json.loads(line[6:]) for line in response.text.splitlines()
                              if line.startswith("data: ") and line != "data: [DONE]"]
                    returned_sources.append([source for event in events for source in event.get("sources", [])])

                for messages in prompts:
                    self.assertEqual(messages[1:-1], history)
                off, selected, notes_only, automatic, legacy = [messages[-1]["content"] for messages in prompts]
                self.assertIn("只核对技术事实", off)
                self.assertNotIn("本空间的已确认事实", off)
                self.assertIn("本空间的已确认事实", selected)
                self.assertIn("已确认运行版本", selected)
                self.assertNotIn("仅在自动模式中使用", selected)
                self.assertIn("已确认运行版本", notes_only)
                self.assertNotIn("本空间的已确认事实", notes_only)
                self.assertEqual(notes_only, legacy)
                self.assertIn("仅在自动模式中使用", automatic)
                self.assertNotIn("已确认运行版本", automatic)
                self.assertEqual(returned_sources[1], [{
                    "workspaceId": workspace, "conversationId": base["conversationId"], "documentId": "guide",
                    "name": "guide.md", "chunk": 1,
                }])
                self.assertEqual({source["documentId"] for source in returned_sources[3]}, {"guide", "unselected"})
                self.assertTrue(all(not returned_sources[index] for index in (0, 2, 4)))

                saved = await browser.post(content_url, headers=headers, json={
                    "kind": "artifact", "title": "复习提纲", "body": "根据教材整理的正文",
                    "conversationId": base["conversationId"], "sources": [{"documentId": "guide", "chunk": 1}],
                })
                self.assertEqual(saved.status_code, 201, saved.text)
                item_id = saved.json()["content"]["id"]
                detail = content_url + "/" + item_id
                response = await browser.get(f"/workspaces/{other}/contents/{item_id}")
                self.assertEqual(response.status_code, 404)
                removed = await browser.delete("/workspace-documents/guide", headers=headers)
                self.assertEqual(removed.status_code, 204)
                archived = (await browser.get(detail, headers=headers)).json()["content"]
                self.assertEqual(archived["body"], "根据教材整理的正文")
                self.assertFalse(archived["sources"][0]["available"])

        loop = asyncio.SelectorEventLoop if sys.platform == "win32" else None
        asyncio.run(exercise(), loop_factory=loop)
