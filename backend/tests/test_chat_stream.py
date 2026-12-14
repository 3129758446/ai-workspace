import asyncio
import json
import socket
import unittest

import httpx
import uvicorn
from fastapi import FastAPI

from app.ai_core.chat import ChatFailure, ChatService
from app.config.access import workspace_access
from app.models.workspace import Workspace
from app.routers.chat import router


BODY = {"model": "qwen3.7-plus", "messages": [{"role": "user", "content": "hi"}]}
DELTA = 'data: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\n'.encode()
DONE = b"data: [DONE]\n\n"


class Payload(httpx.AsyncByteStream):
    def __init__(self, data):
        # 保存分片样本和模拟流关闭时使用的状态。
        self.data = data
        self.closed = asyncio.Event()

    async def __aiter__(self):
        # 按给定顺序逐段输出模拟响应数据。
        for value in self.data:
            yield bytes([value])

    async def aclose(self):
        # 标记模拟上游流已关闭。
        self.closed.set()


def app_for(client, keys):
    # 构造注入测试聊天客户端和身份依赖的 FastAPI 应用。
    app = FastAPI()
    app.state.chat_service = ChatService(client, keys)
    # 为测试请求返回固定的已授权工作空间。
    app.dependency_overrides[workspace_access] = lambda: Workspace(id="test-space")
    app.include_router(router)
    return app


class AiCoreTests(unittest.IsolatedAsyncioTestCase):
    async def test_core_without_fastapi_and_split_frames(self):
        # 验证 AI 核心可独立运行并处理分片的 SSE 响应。
        metadata = b'data: {"choices":[{"delta":{"content":null},"finish_reason":"stop"}]}\n\n'
        usage = b'data: {"choices":[],"usage":{"completion_tokens":1}}\n\n'
        upstream = Payload(b": ping\r\n\r\n" + DELTA + metadata + usage + DONE)

        def transport(request):
            # 返回包含拆分帧的模拟模型响应。
            self.assertEqual(request.url.host, "dashscope.aliyuncs.com")
            self.assertEqual(request.headers["authorization"], "Bearer fake")
            outgoing = json.loads(request.content)
            self.assertEqual(outgoing["messages"][0]["role"], "system")
            self.assertTrue(outgoing["stream"])
            self.assertNotIn("max_tokens", outgoing)
            self.assertNotIn("enable_thinking", outgoing)
            return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=upstream)

        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            core = ChatService(client, {"dashscope": "fake"})
            async with core.stream(BODY["model"], BODY["messages"]) as stream:
                self.assertEqual([text async for text in stream], ["你好"])
            self.assertTrue(upstream.closed.is_set())

    async def test_catalog_validation_and_provider_setting(self):
        # 验证模型目录、请求校验和向供应商转发的设置。
        def transport(request):
            # 记录发往供应商的请求并返回固定结果。
            self.assertEqual(request.url.host, "api.deepseek.com")
            outgoing = json.loads(request.content)
            self.assertEqual(outgoing["thinking"], {"type": "disabled"})
            self.assertEqual(outgoing["messages"][-1]["content"][1]["type"], "image_url")
            return httpx.Response(200, json={"choices": [{"message": {"content": "complete"}}]})

        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as upstream:
            app = app_for(upstream, {"deepseek": "fake"})
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                catalog = (await client.get("/chat/models")).json()
                self.assertEqual(catalog["defaults"], {"text": "deepseek-flash", "image": "deepseek-flash"})
                self.assertEqual((await client.post("/chat/completions", json=BODY)).status_code, 503)
                response = await client.post("/chat/completions", json={**BODY, "model": "unknown"})
                self.assertEqual(response.json()["error"]["code"], "UNKNOWN_MODEL")
                response = await client.post("/chat/completions", json={
                    "model": "deepseek-v4-pro",
                    "messages": [{"role": "user", "content": [
                        {"type": "image_url", "image_url": {"url": "data:image/png;base64,AA=="}},
                    ]}],
                })
                self.assertEqual(response.json()["error"]["code"], "UNSUPPORTED_IMAGE")
                response = await client.post("/chat/completions", json={
                    "model": "deepseek-flash",
                    "messages": [{"role": "user", "content": [
                        {"type": "text", "text": "describe the image"},
                        {"type": "image_url", "image_url": {"url": "data:image/png;base64,AA=="}},
                    ]}],
                })
                self.assertIn("complete", response.text)
                self.assertTrue(response.text.endswith("data: [DONE]\n\n"))

    async def test_no_keys_and_http_failures(self):
        # 验证缺少模型凭据和上游 HTTP 失败的响应。
        cases = [
            (401, 502, "UPSTREAM_AUTH"), (403, 502, "UPSTREAM_PERMISSION"),
            (429, 429, "RATE_LIMITED"), (500, 502, "UPSTREAM_REJECTED"),
        ]
        for source, expected, code in cases:
            with self.subTest(code=code):
                async with httpx.AsyncClient(transport=httpx.MockTransport(
                    # 用预设的 HTTP 状态码模拟上游请求失败。
                    lambda _: httpx.Response(source, json={"secret": "must-not-leak"}),
                )) as upstream:
                    app = app_for(upstream, {"dashscope": "fake"})
                    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                        response = await client.post("/chat/completions", json=BODY)
                        self.assertEqual(response.status_code, expected)
                        self.assertEqual(response.json()["error"]["code"], code)
                        self.assertNotIn("must-not-leak", response.text)
        async with httpx.AsyncClient() as client:
            self.assertEqual(ChatService(client, {}).defaults(), {"text": None, "image": None})

    async def test_missing_done_is_a_stream_failure(self):
        # 验证缺少结束帧的流会被判定为失败。
        async with httpx.AsyncClient(transport=httpx.MockTransport(
            # 模拟只有正文分片、缺少结束帧的上游响应。
            lambda _: httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=Payload(DELTA)),
        )) as upstream:
            core = ChatService(upstream, {"dashscope": "fake"})
            with self.assertRaises(ChatFailure) as raised:
                async with core.stream(BODY["model"], BODY["messages"]) as stream:
                    self.assertEqual(await anext(stream), "你好")
                    await anext(stream)
            self.assertEqual(raised.exception.code, "UPSTREAM_STREAM_INTERRUPTED")

    async def test_malformed_stream_frame_is_not_reported_as_success(self):
        # 验证格式损坏的流式消息不会被当作成功回复。
        for frame in (b'{"choices":"invalid"}', b'{"choices":[{"delta":{"content":42}}]}'):
            with self.subTest(frame=frame):
                payload = DELTA + b"data: " + frame + b"\n\n" + DONE
                async with httpx.AsyncClient(transport=httpx.MockTransport(
                    # 模拟携带无效帧内容的上游响应。
                    lambda _: httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=Payload(payload)),
                )) as upstream:
                    app = app_for(upstream, {"dashscope": "fake"})
                    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                        response = await client.post("/chat/completions", json=BODY)
                    self.assertIn("UPSTREAM_STREAM_INTERRUPTED", response.text)
                    self.assertNotIn("[DONE]", response.text)

    async def test_done_without_visible_text_is_not_reported_as_success(self):
        # 验证没有可见正文的结束帧不会被当作成功回复。
        async with httpx.AsyncClient(transport=httpx.MockTransport(
            # 模拟只发送结束帧、没有可见正文的上游响应。
            lambda _: httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=Payload(DONE)),
        )) as upstream:
            app = app_for(upstream, {"dashscope": "fake"})
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                response = await client.post("/chat/completions", json=BODY)
            self.assertIn("UPSTREAM_STREAM_INTERRUPTED", response.text)
            self.assertNotIn("[DONE]", response.text)

    async def test_output_limit_returns_partial_reply_and_an_error(self):
        # 验证输出达到上限时返回已生成正文及对应错误。
        finish = b'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n'
        responses = (
            httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=Payload(DELTA + finish + DONE)),
            httpx.Response(200, json={"choices": [{"message": {"content": "你好"}, "finish_reason": "length"}]}),
        )
        for upstream_response in responses:
            async with httpx.AsyncClient(
                # 为模型客户端返回预先构造的截断响应。
                transport=httpx.MockTransport(lambda _: upstream_response),
            ) as upstream:
                app = app_for(upstream, {"dashscope": "fake"})
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                    response = await client.post("/chat/completions", json=BODY)
                    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
                    self.assertEqual(events[0]["choices"][0]["delta"]["content"], "你好")
                    self.assertEqual(events[1]["error"]["code"], "UPSTREAM_OUTPUT_LIMIT")

    async def test_live_asgi_stream_and_disconnect_before_and_after_headers(self):
        # 验证实际 ASGI 流在发送响应头前后都能处理客户端断开。
        waiting = asyncio.Event()
        cancelled = asyncio.Event()
        release = asyncio.Event()

        class BlockingPayload(Payload):
            async def __aiter__(self):
                # 模拟在流读取期间等待外部事件的上游响应。
                yield DELTA
                await release.wait()
                yield DONE

        active_stream = BlockingPayload(b"")

        async def upstream_route(request):
            # 按测试阶段提供等待连接或阻塞读取的模拟上游。
            if "wait before headers" in request.content.decode():
                waiting.set()
                try:
                    await asyncio.Future()
                finally:
                    cancelled.set()
            return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=active_stream)

        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream_route)) as upstream:
            app = app_for(upstream, {"dashscope": "fake"})
            with socket.socket() as listener:
                listener.bind(("127.0.0.1", 0))
                address = listener.getsockname()
                server = uvicorn.Server(uvicorn.Config(app, log_level="critical", lifespan="off"))
                running = asyncio.create_task(server.serve(sockets=[listener]))
                try:
                    async with asyncio.timeout(5):
                        while not server.started:
                            await asyncio.sleep(.01)
                    _, writer = await asyncio.open_connection(*address)
                    body = json.dumps({"model": BODY["model"], "messages": [{"role": "user", "content": "wait before headers"}]}).encode()
                    writer.write(
                        b"POST /chat/completions HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n" +
                        f"Content-Length: {len(body)}\r\n\r\n".encode() + body,
                    )
                    await writer.drain()
                    try:
                        await asyncio.wait_for(waiting.wait(), 3)
                    finally:
                        writer.close()
                        await writer.wait_closed()
                    await asyncio.wait_for(cancelled.wait(), 3)

                    async with httpx.AsyncClient(base_url=f"http://{address[0]}:{address[1]}", timeout=3) as client:
                        async with client.stream("POST", "/chat/completions", json=BODY) as response:
                            first = await anext(response.aiter_lines())
                            self.assertEqual(json.loads(first.removeprefix("data: "))["choices"][0]["delta"]["content"], "你好")
                            self.assertFalse(active_stream.closed.is_set())
                    await asyncio.wait_for(active_stream.closed.wait(), 3)
                finally:
                    release.set()
                    server.should_exit = True
                    await asyncio.wait_for(running, 5)
