import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useSendMessage } from "../useSendMessage";
import * as api from "../../../api/chat";
import { useStreamingMessages } from "../../../store/chat/streamingMessages";
import { useChatStore } from "../../../store/chat/chatStore";
import { createConversationRecord } from "../../../store/chat/chatStore.helpers";

/**
 * Hook 测试：useSendMessage.test.ts
 * 目标：验证核心消息发送链路。
 * 大厂价值点：这是项目最复杂的逻辑。测试覆盖了从“点击发送”到“流式回填”的全过程，模拟了 API 成功、失败、中断等多种工业级场景。
 */

// 1. Mock 依赖项
vi.mock("../../../api/chat", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../api/chat")>(),
  streamChatCompletion: vi.fn(),
  fetchChatModels: vi.fn(),
  saveChatDocuments: vi.fn(),
}));

vi.mock("../../../utils/helpers", async () => {
  const actual = await vi.importActual("../../../utils/helpers");
  return {
    ...actual,
    uid: vi.fn((p) => `${p}-123`),
  };
});

describe("useSendMessage Hook 测试", () => {
  const mockParams = {
    mode: "chat" as const,
    conversationId: "conv-1",
    input: "你好",
    modelProvider: "qwen3.7-plus",
    isStreaming: false,
    uploadingImages: [],
    uploadingFiles: [],
    navigate: vi.fn(),
    removeUploadingImage: vi.fn(),
    removeUploadingFile: vi.fn(),
    setInput: vi.fn(),
    addUiMessage: vi.fn(),
    updateUiMessageText: vi.fn(),
    pushHistory: vi.fn(),
    removeHistoryMessage: vi.fn(),
    setAbortController: vi.fn(),
    setStreaming: vi.fn(),
    ensureConversation: vi.fn(),
    createConversation: vi.fn(() => "new-conv"),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.saveChatDocuments).mockResolvedValue(undefined);
    vi.mocked(api.fetchChatModels).mockResolvedValue({
      items: [
        { id: "qwen3.7-plus", label: "千问 3.7 Plus", group: "千问", supportsImages: true },
        { id: "deepseek-v4-pro", label: "DS V4 Pro", group: "DeepSeek", supportsImages: false },
        { id: "deepseek-flash", label: "DS V4.1 Flash", group: "DeepSeek", supportsImages: true },
      ],
      defaults: { text: "deepseek-flash", image: "qwen3.7-plus" },
    });
  });

  it("batches cumulative stream snapshots and commits the final text without another frame", async () => {
    let frame: FrameRequestCallback | undefined;
    const requestFrame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frame = callback;
      return 42;
    });
    const cancelFrame = vi.spyOn(window, "cancelAnimationFrame");
    try {
      vi.mocked(api.streamChatCompletion).mockImplementation(async (_model, _history, _signal, onText) => {
        onText("你");
        onText("你好");
        expect(requestFrame).toHaveBeenCalledTimes(1);
        expect(mockParams.updateUiMessageText).not.toHaveBeenCalled();
        frame?.(16);
        expect(useStreamingMessages.getState()["assistant-123"]).toBe("你好");
        onText("你好世界");
        return "你好世界";
      });
      const { result } = renderHook(() => useSendMessage(mockParams));
      await act(async () => { await result.current(); });
      expect(mockParams.updateUiMessageText.mock.calls).toEqual([
        ["conv-1", "assistant-123", "你好世界", { answerText: "你好世界", sources: [] }],
      ]);
      expect(useStreamingMessages.getState()["assistant-123"]).toBeUndefined();
      expect(cancelFrame).toHaveBeenCalledWith(42);
    } finally {
      requestFrame.mockRestore();
      cancelFrame.mockRestore();
    }
  });

  it("commits received partial text with an interruption notice even before the next frame", async () => {
    const requestFrame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(42);
    try {
      vi.mocked(api.streamChatCompletion).mockImplementation(async (_model, _history, _signal, onText) => {
        onText("<details>已收到的正文");
        throw new api.ApiError("模型回复中断，请重试。", 200, "UPSTREAM_STREAM_INTERRUPTED");
      });
      const { result } = renderHook(() => useSendMessage(mockParams));
      await act(async () => { await result.current(); });
      expect(mockParams.updateUiMessageText).toHaveBeenCalledWith(
        "conv-1", "assistant-123", "> 本轮回复已中断。模型回复中断，请重试。\n\n<details>已收到的正文", { answerText: "" },
      );
      expect(mockParams.pushHistory.mock.calls).toEqual([["conv-1", { role: "user", content: "你好" }]]);
      expect(api.streamChatCompletion).toHaveBeenCalledTimes(1);
    } finally {
      requestFrame.mockRestore();
    }
  });

  it("preserves the visible text and discards the pending frame when stopped", async () => {
    let frame: FrameRequestCallback | undefined;
    const requestFrame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frame = callback;
      return 42;
    });
    const cancelFrame = vi.spyOn(window, "cancelAnimationFrame");
    try {
      vi.mocked(api.streamChatCompletion).mockImplementation(async (_model, _history, signal, onText) => {
        onText("已显示");
        frame?.(16);
        onText("已显示，仍在缓冲");
        const controller = mockParams.setAbortController.mock.calls[0][1] as AbortController;
        controller.abort();
        signal.throwIfAborted();
        return "已显示，仍在缓冲";
      });
      const { result } = renderHook(() => useSendMessage(mockParams));
      await act(async () => { await result.current(); });
      expect(cancelFrame).toHaveBeenCalledWith(42);
      expect(mockParams.updateUiMessageText.mock.calls).toEqual([["conv-1", "assistant-123", "已显示", { answerText: "" }]]);
      expect(mockParams.removeHistoryMessage).toHaveBeenCalledTimes(1);
      expect(useStreamingMessages.getState()["assistant-123"]).toBeUndefined();
    } finally {
      requestFrame.mockRestore();
      cancelFrame.mockRestore();
    }
  });

  it("发送普通文本消息时，应正确触发 UI 更新和 API 调用", async () => {
    const { result } = renderHook(() => useSendMessage(mockParams));
    const sendMessage = result.current;

    // 模拟流式返回成功
    vi.mocked(api.streamChatCompletion).mockResolvedValue("AI回复内容");

    await act(async () => {
      await sendMessage();
    });

    // 验证是否添加了用户消息
    expect(mockParams.addUiMessage).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({
        role: "user",
        text: "你好",
      }),
    );

    // 验证是否清空了输入框
    expect(mockParams.setInput).toHaveBeenCalledWith("conv-1", "");

    // 验证是否开启了流式状态
    expect(mockParams.setStreaming).toHaveBeenCalledWith("conv-1", true);

    // 验证 API 调用
    expect(api.streamChatCompletion).toHaveBeenCalled();

    // 验证最终是否结束了流式状态
    expect(mockParams.setStreaming).toHaveBeenLastCalledWith("conv-1", false);
  });

  it("如果正在流式输出中，重复调用 sendMessage 应被忽略", async () => {
    const { result } = renderHook(() =>
      useSendMessage({ ...mockParams, isStreaming: true }),
    );
    const sendMessage = result.current;

    await act(async () => {
      await sendMessage();
    });

    expect(mockParams.addUiMessage).not.toHaveBeenCalled();
    expect(api.streamChatCompletion).not.toHaveBeenCalled();
  });

  it("发送时使用选中型号，并在 V4 Pro 不支持新图片时保留草稿", async () => {
    vi.mocked(api.streamChatCompletion).mockResolvedValue("AI回复内容");
    const modelProvider = "deepseek-v4-pro" as const;
    const { result, rerender } = renderHook((withImage: boolean) =>
      useSendMessage({
        ...mockParams,
        modelProvider,
        uploadingImages: withImage
          ? [{ id: "image-1", file: new File([], "test.png"), url: "data:image/png;base64,AA==" }]
          : [],
      }), { initialProps: false });

    await act(async () => { await result.current(); });
    expect(vi.mocked(api.streamChatCompletion).mock.calls[0]?.[0]).toBe("deepseek-v4-pro");
    vi.clearAllMocks();
    rerender(true);
    await act(async () => { await result.current(); });
    expect(api.streamChatCompletion).not.toHaveBeenCalled();
    expect(mockParams.removeUploadingImage).not.toHaveBeenCalled();
    expect(mockParams.addUiMessage).toHaveBeenCalledWith("conv-1",
      expect.objectContaining({ text: expect.stringContaining("不支持图片") }));
  });

  it("当 API 报错时，应正确展示错误提示并恢复状态", async () => {
    const onTurnSelectionSent = vi.fn();
    const { result } = renderHook(() => useSendMessage({
      ...mockParams, onTurnSelectionSent,
      turnSelection: { mode: "selected", files: [], notes: [{ id: "note", title: "学习笔记" }] },
    }));
    const sendMessage = result.current;

    // 模拟 API 报错 (429 限流)
    const error = new api.ApiError("请求频率或额度受限", 429, "RATE_LIMITED");
    vi.mocked(api.streamChatCompletion).mockRejectedValue(error);

    await act(async () => {
      await sendMessage();
    });

    // 验证是否显示了限流相关的错误文案
    expect(mockParams.updateUiMessageText).toHaveBeenCalledWith(
      "conv-1",
      expect.any(String),
      expect.stringContaining("请求频率或额度受限"),
      { answerText: "" },
    );
    expect(onTurnSelectionSent).not.toHaveBeenCalled();

    // 验证状态恢复
    expect(mockParams.setStreaming).toHaveBeenLastCalledWith("conv-1", false);
  });

  it("没有已配置的模型时保留当前草稿", async () => {
    vi.mocked(api.fetchChatModels).mockResolvedValueOnce({ items: [], defaults: { text: null, image: null } });
    const { result } = renderHook(() => useSendMessage(mockParams));
    await act(async () => { await result.current(); });
    expect(api.streamChatCompletion).not.toHaveBeenCalled();
    expect(mockParams.setInput).not.toHaveBeenCalled();
    expect(mockParams.addUiMessage).toHaveBeenCalledWith("conv-1",
      expect.objectContaining({ text: expect.stringContaining("服务端模型") }));
  });

  it.each([false, true])("先提交文档再发送问答，取消上传时不发送（%s）", async (cancel) => {
    const text = "测试文档包含完整的项目开发、交付及验收细节。".repeat(800);
    const file = new File([text], "plan.md", { type: "text/markdown" });
    const readyFile = {
      id: "file-long", name: file.name, size: file.size, type: file.type,
      extension: "md", file, createdAt: 1, status: "ready" as const, text,
    };
    vi.mocked(api.saveChatDocuments).mockImplementationOnce(async (_conversation, _files, signal) => {
      expect(mockParams.setStreaming).toHaveBeenCalledWith("conv-1", true);
      expect(api.streamChatCompletion).not.toHaveBeenCalled();
      if (cancel) {
        (mockParams.setAbortController.mock.calls[0][1] as AbortController).abort();
        signal.throwIfAborted();
      }
    });
    vi.mocked(api.streamChatCompletion).mockResolvedValue("回复");
    const { result } = renderHook(() => useSendMessage({
      ...mockParams, input: "总结一下", uploadingFiles: [readyFile],
    }));
    await act(async () => { await result.current(); });
    const calls = vi.mocked(api.streamChatCompletion).mock.calls;
    if (cancel) {
      expect(calls).toHaveLength(0);
      expect(mockParams.pushHistory).not.toHaveBeenCalled();
      expect(mockParams.removeUploadingFile).not.toHaveBeenCalled();
    } else {
      expect(calls).toHaveLength(1);
      expect(calls[0][2]).toBe(vi.mocked(api.saveChatDocuments).mock.calls[0][2]);
      expect(calls[0][4]).toMatchObject({ conversationId: "conv-1", documentIds: ["file-long"] });
    }
  });

  it("首页模式下，调用 sendMessage 应执行跳转而非直接发送", async () => {
    const { result } = renderHook(() =>
      useSendMessage({ ...mockParams, mode: "home" }),
    );
    const sendMessage = result.current;

    await act(async () => {
      await sendMessage("快捷问题");
    });

    // 验证是否执行了路由跳转
    expect(mockParams.navigate).toHaveBeenCalledWith(
      expect.stringContaining("/chat/"),
      expect.objectContaining({
        state: expect.objectContaining({
          draftPrompt: "快捷问题",
          shouldAutoSend: true,
        }),
      }),
    );
    // 验证没有触发 API
    expect(api.streamChatCompletion).not.toHaveBeenCalled();
  });

  it("发送文本并附带文件时，用户消息应保留原文和附件元数据", async () => {
    const readyFile = {
      id: "file-1",
      file: new File(["hello"], "需求.txt", { type: "text/plain" }),
      name: "需求.txt",
      size: 5,
      type: "text/plain",
      extension: ".txt",
      status: "ready" as const,
      text: "hello",
      createdAt: Date.now(),
    };
    const { result } = renderHook(() =>
      useSendMessage({
        ...mockParams,
        input: "请帮我总结",
        uploadingFiles: [readyFile],
      }),
    );
    const sendMessage = result.current;

    vi.mocked(api.streamChatCompletion).mockResolvedValue("AI回复内容");

    await act(async () => {
      await sendMessage();
    });

    expect(mockParams.addUiMessage).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({
        role: "user",
        text: "请帮我总结",
        attachments: [{ id: "file-1", name: "需求.txt", size: 5 }],
      }),
    );
  });

  it("请求历史保存用户原始问题，文件正文单独上传", async () => {
    const readyFile = {
      id: "file-ordinary",
      file: new File(["HTTP 缓存和 Last-Modified 的内容。"], "cache.md", {
        type: "text/markdown",
      }),
      name: "cache.md",
      size: 30,
      type: "text/markdown",
      extension: "md",
      status: "ready" as const,
      text: "HTTP 缓存和 Last-Modified 的内容。",
      createdAt: Date.now(),
    };
    const { result } = renderHook(() =>
      useSendMessage({
        ...mockParams,
        input: "讲解一下 Axios 请求错误监控",
        uploadingFiles: [readyFile],
      }),
    );

    vi.mocked(api.streamChatCompletion).mockResolvedValue("AI回复内容");

    await act(async () => {
      await result.current();
    });

    expect(mockParams.pushHistory).toHaveBeenCalledWith("conv-1", {
      role: "user",
      content: "讲解一下 Axios 请求错误监控",
    });
    expect(api.streamChatCompletion).toHaveBeenCalledTimes(1);
  });

  it("keeps the new draft and pending attachments while the sent file is being saved", async () => {
    const previous = useChatStore.getState().conversations;
    const ready = {
      id: "sent-file", name: "sent.md", size: 4, type: "text/markdown",
      extension: "md" as const, status: "ready" as const, text: "test",
      file: new File(["test"], "sent.md"), createdAt: 0,
    };
    const pending = { ...ready, id: "pending-file", status: "parsing" as const };
    useChatStore.setState({ conversations: {
      "conv-1": { ...createConversationRecord("conv-1"), draftInput: mockParams.input },
    } });
    const removeUploadingFile = vi.fn();
    vi.mocked(api.saveChatDocuments).mockImplementationOnce(async () => {
      useChatStore.getState().setDraftInput("conv-1", "下一条草稿");
    });
    vi.mocked(api.streamChatCompletion).mockResolvedValue("已回复");
    try {
      const { result } = renderHook(() => useSendMessage({
        ...mockParams, uploadingFiles: [ready, pending], removeUploadingFile,
      }));
      await act(async () => { await result.current(); });
      expect(mockParams.setInput).not.toHaveBeenCalled();
      expect(removeUploadingFile.mock.calls).toEqual([["conv-1", "sent-file"]]);
    } finally {
      useChatStore.setState({ conversations: previous });
    }
  });

  it.each([
    ["", "原始问题"],
    ["下一条草稿", "下一条草稿"],
  ])("keeps the submitted attachment and restores the draft after a model failure (%s)", async (newDraft, expected) => {
    const previous = useChatStore.getState().conversations;
    useChatStore.setState({ conversations: {
      "conv-1": { ...createConversationRecord("conv-1"), draftInput: "原始问题" },
    } });
    const ready = {
      id: "retry-file", name: "retry.md", size: 4, type: "text/markdown",
      extension: "md" as const, status: "ready" as const, text: "test",
      file: new File(["test"], "retry.md"), createdAt: 0,
    };
    vi.mocked(api.streamChatCompletion).mockImplementationOnce(async () => {
      if (newDraft) useChatStore.getState().setDraftInput("conv-1", newDraft);
      throw new api.ApiError("模型服务暂时不可用", 502, "UPSTREAM_UNAVAILABLE");
    });
    try {
      const { result } = renderHook(() => useSendMessage({
        ...mockParams,
        uploadingFiles: [ready],
        setInput: useChatStore.getState().setDraftInput,
        turnSelection: { mode: "selected", files: [], notes: [] },
      }));
      await act(async () => { await result.current(); });
      expect(api.saveChatDocuments).toHaveBeenCalled();
      expect(mockParams.removeUploadingFile).not.toHaveBeenCalled();
      expect(useChatStore.getState().conversations["conv-1"].draftInput).toBe(expected);
    } finally {
      useChatStore.setState({ conversations: previous });
    }
  });

  it("passes explicitly selected notes and retains the raw answer and server sources", async () => {
    const source = { workspaceId: "study", conversationId: "conv-1", documentId: "guide", name: "guide.md", chunk: 1 };
    vi.mocked(api.streamChatCompletion).mockImplementationOnce(async (_model, _messages, _signal, _update, options) => {
      options?.onSources?.([source]);
      return "回答";
    });
    const { result } = renderHook(() => useSendMessage({
      ...mockParams, turnSelection: { mode: "selected", files: [], notes: [{ id: "notes", title: "笔记" }] },
    }));
    await act(async () => { await result.current(); });
    expect(vi.mocked(api.streamChatCompletion).mock.calls[0]?.[4]).toMatchObject({
      contextMode: "selected", noteIds: ["notes"],
    });
    expect(mockParams.updateUiMessageText).toHaveBeenCalledWith("conv-1", "assistant-123",
      expect.stringContaining("/documents?file=guide&workspace=study"), { answerText: "回答", sources: [source] });
  });

  it("allows uploads with a question in off mode but omits text file and note context", async () => {
    const file = {
      id: "upload", name: "upload.md", size: 4, type: "text/markdown", extension: "md",
      status: "ready" as const, text: "test", file: new File(["test"], "upload.md"), createdAt: 0,
    };
    vi.mocked(api.streamChatCompletion).mockResolvedValue("回答");
    const { result } = renderHook(() => useSendMessage({
      ...mockParams, input: "", uploadingFiles: [file], turnSelection: {
        mode: "off", files: [], notes: [{ id: "old-note", title: "之前选中的笔记" }],
      },
    }));
    await act(async () => { await result.current(); });
    expect(api.saveChatDocuments).not.toHaveBeenCalled();
    expect(api.streamChatCompletion).not.toHaveBeenCalled();

    await act(async () => { await result.current("不用资料来回答"); });
    expect(api.saveChatDocuments).toHaveBeenCalled();
    const options = vi.mocked(api.streamChatCompletion).mock.calls[0]?.[4];
    expect(options?.contextMode).toBe("off");
    expect(options?.documentIds).toBeUndefined();
    expect(options?.noteIds).toBeUndefined();
  });

  it.each(["总结一下", "500字分点讲解重点"])(
    "上传文件后提问“%s”，正文留在后端文档接口",
    async (input) => {
      const readyFile = {
        id: "file-summary",
        file: new File(["React 和 Vue 面试题。"], "frontend.md", {
          type: "text/markdown",
        }),
        name: "frontend.md",
        size: 18,
        type: "text/markdown",
        extension: "md",
        status: "ready" as const,
        text: "React 和 Vue 面试题。",
          createdAt: Date.now(),
      };
      const { result } = renderHook(() =>
        useSendMessage({
          ...mockParams,
          input,
          uploadingFiles: [readyFile],
        }),
      );

      vi.mocked(api.streamChatCompletion).mockResolvedValue("AI回复内容");

      await act(async () => {
        await result.current();
      });

      const [, message] = mockParams.pushHistory.mock.calls[0];
      expect(message.role).toBe("user");
      expect(message.content).toBe(input);
      expect(api.saveChatDocuments).toHaveBeenCalledWith(
        "conv-1", [expect.objectContaining({ text: "React 和 Vue 面试题。" })], expect.any(AbortSignal),
      );
      expect(api.streamChatCompletion).toHaveBeenCalledWith(
        "qwen3.7-plus", expect.any(Array), expect.any(AbortSignal), expect.any(Function),
        expect.objectContaining({ documentIds: ["file-summary"] }),
      );
    },
  );
});
