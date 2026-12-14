import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchChatModels, streamChatCompletion } from "../chat";

function mockStream(body: string) {
  const bytes = new TextEncoder().encode(body);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  return vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
    new Response(stream, { headers: { "content-type": "text/event-stream" } }),
  ));
}

afterEach(() => vi.unstubAllGlobals());

it("deduplicates concurrent model requests and refreshes the directory on the next call", async () => {
  const empty = { items: [], defaults: { text: null, image: null } };
  const provider = { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", group: "DeepSeek", supportsImages: false };
  const configured = { items: [provider], defaults: { text: provider.id, image: null } };
  const fetchModels = vi.fn()
    .mockResolvedValueOnce(Response.json(empty))
    .mockResolvedValueOnce(Response.json(configured));
  vi.stubGlobal("fetch", fetchModels);
  await expect(Promise.all([fetchChatModels(), fetchChatModels()])).resolves.toEqual([empty, empty]);
  await expect(fetchChatModels()).resolves.toEqual(configured);
  expect(fetchModels).toHaveBeenCalledTimes(2);
});

describe("FastAPI chat transport", () => {
  it("uses the same-origin route without credentials and decodes split UTF-8 SSE", async () => {
    mockStream(': ping\r\n\r\ndata: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\n' +
      'data: {"choices":[{"delta":{"content":"世界"}}]}\n\ndata: [DONE]\n\n');
    const signal = new AbortController().signal;
    const messages = [{ role: "user", content: "hi" }] as const;
    const onDelta = vi.fn();

    await expect(streamChatCompletion("qwen3.7-plus", [...messages], signal, onDelta)).resolves.toBe("你好世界");
    expect(onDelta.mock.calls).toEqual([["你好"], ["你好世界"]]);
    const [endpoint, options] = vi.mocked(fetch).mock.calls[0];
    expect(endpoint).toBe("/local-api/chat/completions");
    expect(new Headers(options?.headers).has("Authorization")).toBe(false);
    expect(JSON.parse(String(options?.body))).toEqual({ model: "qwen3.7-plus", messages });
    expect(options?.signal).toBe(signal);
  });

  it("sends the workspace and explicit note selection and returns actual sources", async () => {
    const source = { workspaceId: "study", conversationId: "chat", documentId: "guide", name: "教程.md", chunk: 1 };
    mockStream('data: {"choices":[{"delta":{"content":"结论"}}]}\n\n' +
      `data: ${JSON.stringify({ sources: [source] })}\n\ndata: [DONE]\n\n`);
    const onSources = vi.fn();
    await streamChatCompletion("qwen3.7-plus", [], new AbortController().signal, vi.fn(), {
      workspace: { id: "study" }, conversationId: "chat", contextMode: "selected", noteIds: ["notes"], onSources,
    });
    const [, options] = vi.mocked(fetch).mock.calls[0];
    expect(new Headers(options?.headers).get("X-Workspace-Id")).toBe("study");
    expect(JSON.parse(String(options?.body))).toEqual({
      model: "qwen3.7-plus", messages: [], workspaceId: "study", conversationId: "chat",
      contextMode: "selected", noteIds: ["notes"],
    });
    expect(onSources).toHaveBeenCalledWith([source]);
  });

  it.each([
    ['data: {"error":{"code":"UPSTREAM_STREAM_INTERRUPTED","message":"中断"}}\n\n', "中断"],
    ['', "模型回复中断"],
  ])("rejects interrupted streams and does not report successful partial text", async (terminal, message) => {
    mockStream('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n' + terminal);
    const onDelta = vi.fn();
    await expect(streamChatCompletion("qwen3.7-plus", [], new AbortController().signal, onDelta))
      .rejects.toMatchObject({ code: "UPSTREAM_STREAM_INTERRUPTED", message: expect.stringContaining(message) });
    expect(onDelta).toHaveBeenCalledWith("partial");
  });

  it.each([
    'data: {"choices":[{"delta":{"content":"   "}}]}\n\ndata: [DONE]\n\n',
    'data: null\n\n',
    'data: {"choices":\n\n',
    'data: {"choices":[{"delta":{"content":123}}]}\n\ndata: {"choices":[{"delta":{"content":"结论"}}]}\n\ndata: [DONE]\n\n',
  ])("rejects empty or malformed stream frames with a stable interrupted error", async (body) => {
    mockStream(body);
    const onSources = vi.fn();
    await expect(streamChatCompletion("qwen3.7-plus", [], new AbortController().signal, vi.fn(), {
      conversationId: "chat", onSources,
    })).rejects.toMatchObject({ code: "UPSTREAM_STREAM_INTERRUPTED" });
    expect(onSources).not.toHaveBeenCalled();
  });

  it("checks the SSE media type and cancels an unexpected response body", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"结论"}}]}\n\ndata: [DONE]\n\n'));
      },
      cancel,
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, {
      headers: { "content-type": "text/event-stream-extra" },
    })));
    await expect(streamChatCompletion("qwen3.7-plus", [], new AbortController().signal, vi.fn()))
      .rejects.toThrow("服务端没有返回有效的流式响应。");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("preserves a sanitized HTTP error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ error: { code: "RATE_LIMITED", message: "请稍后重试" } }),
      { status: 429 },
    )));
    await expect(streamChatCompletion("qwen3.7-plus", [], new AbortController().signal, vi.fn()))
      .rejects.toMatchObject({ status: 429, code: "RATE_LIMITED", message: "请稍后重试" });
  });
});
