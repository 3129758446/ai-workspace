import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { useStreamingMessages } from "../../../store/chat/streamingMessages";
import { renderMarkdownToHtml } from "../../../utils/markdown";
import { ChatPanel } from "../ChatPanel";

/**
 * 组件测试：ChatPanel.test.tsx
 * 目标：验证消息列表渲染与流式动画。
 * 大厂价值点：测试了复杂的条件渲染（用户 vs 助手）以及流式输出时的“打字中”状态切换。
 */

// Mock markdown 工具函数
vi.mock("../../../utils/markdown", () => {
  const renderMarkdownToHtml = vi.fn((text: string) => Promise.resolve(`<p>${text}</p>`));
  return {
    renderMarkdownToHtml,
    createMarkdownPreviewRenderer() {
      return async (text: string) => {
        const template = document.createElement("template");
        template.innerHTML = await renderMarkdownToHtml(text);
        return Array.from(template.content.childNodes);
      };
    },
    enhanceCodeBlocks: vi.fn(),
  };
});

describe("ChatPanel 组件渲染测试", () => {
  const mockMessages = [
    { id: "1", role: "user" as const, text: "你好" },
    { id: "2", role: "assistant" as const, text: "我是 AI 助手" },
  ];

  it("应正确渲染用户和助手的消息", async () => {
    render(<ChatPanel messages={mockMessages} isStreaming={false} />);

    expect(screen.getByText("你好")).toBeInTheDocument();
    // 助手消息是异步渲染的
    await waitFor(() => {
      expect(screen.getByText("我是 AI 助手")).toBeInTheDocument();
    });
  });

  it("文件消息展示附件卡片，旧消息数量不匹配时保留原文", () => {
    const document = {
      id: "old-file", name: "会议记录.md", size: 2048,
      type: "text/markdown", extension: "md", text: "", createdAt: 1,
    };
    const oldMessage = { id: "old", role: "user" as const, text: "请总结\n（已上传 1 个文件）" };
    const messages = [
      oldMessage,
      { id: "new", role: "user" as const, text: "", attachments: [
        { id: "new-file", name: "需求.txt", size: 512 },
      ] },
    ];
    const { rerender } = render(
      <ChatPanel messages={messages} documentFiles={[document]} isStreaming={false} />,
    );

    expect(screen.getByText("会议记录.md")).toBeInTheDocument();
    expect(screen.getByText("2.0 KB")).toBeInTheDocument();
    expect(screen.getByText("需求.txt")).toBeInTheDocument();
    expect(screen.getByText("512 B")).toBeInTheDocument();
    expect(screen.queryByText(/已上传/)).not.toBeInTheDocument();
    const textBubble = screen.getByText("请总结").closest(".bubble");
    const attachments = screen.getByText("会议记录.md").closest(".sent-file-list");
    expect(attachments).toBeInTheDocument();
    expect(textBubble?.nextElementSibling).toBe(attachments);
    expect(screen.getByText("需求.txt").closest(".message-row")?.querySelector(".bubble")).toBeNull();

    rerender(<ChatPanel messages={messages} documentFiles={[]} isStreaming={false} />);
    expect(screen.getByText(/已上传 1 个文件/)).toBeInTheDocument();
    expect(screen.queryByText("会议记录.md")).not.toBeInTheDocument();
  });

  it("当助手正在流式回复且文本为空时，应显示打字动画", () => {
    const streamingMessages = [
      { id: "1", role: "user" as const, text: "你好" },
      { id: "2", role: "assistant" as const, text: "" },
    ];

    const { container } = render(
      <ChatPanel messages={streamingMessages} isStreaming={true} />,
    );

    // 查找打字动画节点
    const typingDots = container.querySelector(".typing-dots");
    expect(typingDots).toBeInTheDocument();
  });

  it("非最后一条助手消息不应显示打字动画", async () => {
    const messages = [
      { id: "1", role: "assistant" as const, text: "旧消息" },
      { id: "2", role: "user" as const, text: "新问题" },
    ];

    const { container } = render(
      <ChatPanel messages={messages} isStreaming={true} />,
    );

    // 等待异步渲染完成，避免 act 警告
    await waitFor(() => {
      expect(screen.getByText("旧消息")).toBeInTheDocument();
    });

    const typingDots = container.querySelector(".typing-dots");
    expect(typingDots).not.toBeInTheDocument();
  });
});

describe("streaming Markdown preview", () => {
  const streamingMessage = { id: "stream", role: "assistant" as const, text: "" };
  const renderMarkdown = vi.mocked(renderMarkdownToHtml);

  beforeEach(() => {
    renderMarkdown.mockClear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    useStreamingMessages.setState({}, true);
    vi.useRealTimers();
  });

  async function stream(text: string) {
    await act(async () => { useStreamingMessages.setState({ stream: text }); });
  }

  it("shows incoming text immediately and formats only the latest queued snapshot", async () => {
    const { container } = render(<ChatPanel messages={[streamingMessage]} isStreaming />);
    await stream("首段");
    expect(container.querySelector(".streaming-markdown")).toHaveTextContent("首段");

    await stream("首段，旧快照");
    await stream("首段，最新快照");
    expect(container.querySelector(".streaming-text")).toHaveTextContent("，最新快照");
    expect(renderMarkdown.mock.calls).toEqual([["首段"]]);

    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(renderMarkdown.mock.calls).toEqual([["首段"], ["首段，最新快照"]]);
    expect(container.querySelector(".streaming-markdown")).toHaveTextContent("首段，最新快照");
    expect(container.querySelector(".streaming-text")).toBeNull();
  });

  it("renders committed text immediately and ignores late HTML from a pending preview", async () => {
    let resolvePreview: (html: string) => void = () => {};
    renderMarkdown.mockImplementationOnce(() => new Promise((resolve) => { resolvePreview = resolve; }));
    const { rerender, container } = render(<ChatPanel messages={[streamingMessage]} isStreaming />);
    await stream("部分正文");
    await stream("部分正文，随后到达");
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(renderMarkdown.mock.calls).toEqual([["部分正文"]]);

    await act(async () => {
      rerender(<ChatPanel messages={[{ ...streamingMessage, text: "最终正文" }]} isStreaming={false} />);
    });
    expect(renderMarkdown.mock.calls).toEqual([["部分正文"], ["最终正文"]]);
    expect(container.querySelector(".bubble.ai p")).toHaveTextContent("最终正文");

    await act(async () => {
      resolvePreview("<p>迟到的预览</p>");
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(container.querySelector(".bubble.ai p")).toHaveTextContent("最终正文");
    expect(renderMarkdown).toHaveBeenCalledTimes(2);
  });

  it("preserves unchanged preview nodes and replaces earlier content when the next snapshot changes it", async () => {
    renderMarkdown
      .mockResolvedValueOnce('<p><a href="/documents?file=1">资料</a></p><p>第一段</p>')
      .mockResolvedValueOnce('<p><a href="/documents?file=1">资料</a></p><p>第一段内容</p>')
      .mockResolvedValueOnce('<p><a href="/documents?file=2">资料</a></p><p>第一段内容继续</p>');
    const { container } = render(<ChatPanel messages={[streamingMessage]} isStreaming />);
    await stream("第一段");
    const firstLink = container.querySelector<HTMLAnchorElement>(".streaming-markdown a");
    expect(firstLink).not.toBeNull();
    firstLink?.focus();

    await stream("第一段内容");
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(container.querySelector(".streaming-markdown a")).toBe(firstLink);
    expect(document.activeElement).toBe(firstLink);
    expect(container.querySelector(".streaming-markdown p:last-child")).toHaveTextContent("第一段内容");

    await stream("第一段内容继续");
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const updatedLink = container.querySelector(".streaming-markdown a");
    expect(updatedLink).not.toBe(firstLink);
    expect(updatedLink).toHaveAttribute("href", "/documents?file=2");
  });

  it("drops queued work after switching to a different conversation", async () => {
    const { rerender, container } = render(
      <ChatPanel messages={[streamingMessage]} isStreaming conversationId="old" />,
    );
    await stream("旧会话");
    await stream("旧会话，未解析的部分");

    rerender(<ChatPanel messages={[{ ...streamingMessage, id: "new" }]} isStreaming conversationId="new" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });

    expect(renderMarkdown.mock.calls).toEqual([["旧会话"]]);
    expect(container.querySelector(".typing-dots")).toBeInTheDocument();
    expect(container.querySelector(".streaming-markdown")).toBeNull();
  });
});
