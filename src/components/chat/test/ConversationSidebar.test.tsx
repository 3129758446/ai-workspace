import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConversationSidebar } from "../ConversationSidebar";

const conversations = [
  {
    id: "rag",
    title: "RAG 文档问答",
    updatedAt: 20,
    lastMessagePreview: "",
    isStreaming: false,
    isPinned: true,
  },
  {
    id: "sse",
    title: "SSE 流式解析",
    updatedAt: 10,
    lastMessagePreview: "",
    isStreaming: false,
    isPinned: false,
  },
];

describe("ConversationSidebar", () => {
  it("按标题筛选会话", async () => {
    const user = userEvent.setup();
    render(
      <ConversationSidebar
        conversations={conversations}
        currentConversationId={null}
        onCreateConversation={vi.fn()}
        onSelectConversation={vi.fn()}
        onRenameConversation={vi.fn()}
        onToggleConversationPinned={vi.fn()}
        onDeleteConversation={vi.fn()}
      />,
    );

    await user.type(screen.getByRole("searchbox", { name: "搜索会话" }), "RAG");

    expect(screen.getByText("RAG 文档问答")).toBeInTheDocument();
    expect(screen.queryByText("SSE 流式解析")).not.toBeInTheDocument();
  });

  it("点击置顶按钮时通知上层切换置顶状态", async () => {
    const user = userEvent.setup();
    const onToggleConversationPinned = vi.fn();
    render(
      <ConversationSidebar
        conversations={conversations}
        currentConversationId={null}
        onCreateConversation={vi.fn()}
        onSelectConversation={vi.fn()}
        onRenameConversation={vi.fn()}
        onToggleConversationPinned={onToggleConversationPinned}
        onDeleteConversation={vi.fn()}
      />,
    );

    const operationTrigger = screen.getAllByRole("button", { name: "会话操作" })[0];
    await user.click(operationTrigger);
    await user.click(screen.getByRole("button", { name: "取消置顶会话" }));

    expect(onToggleConversationPinned).toHaveBeenCalledWith("rag");
    expect(operationTrigger).toHaveAttribute("aria-expanded", "false");
  });

  it("为置顶标题显示图标，并提供收纳的三个会话操作", () => {
    const { container } = render(
      <ConversationSidebar
        conversations={conversations}
        currentConversationId={null}
        onCreateConversation={vi.fn()}
        onSelectConversation={vi.fn()}
        onRenameConversation={vi.fn()}
        onToggleConversationPinned={vi.fn()}
        onDeleteConversation={vi.fn()}
      />,
    );

    expect(container.querySelector(".conversation-pin-marker")).toHaveTextContent("📌");
    expect(screen.getByRole("button", { name: "取消置顶会话" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "重命名会话" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "删除会话" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "置顶会话" })).toHaveTextContent("📌");
  });

  it("点击会话操作入口后展开操作栏，供触屏与读屏用户使用", async () => {
    const user = userEvent.setup();
    render(
      <ConversationSidebar
        conversations={conversations}
        currentConversationId={null}
        onCreateConversation={vi.fn()}
        onSelectConversation={vi.fn()}
        onRenameConversation={vi.fn()}
        onToggleConversationPinned={vi.fn()}
        onDeleteConversation={vi.fn()}
      />,
    );

    const operationTriggers = screen.getAllByRole("button", { name: "会话操作" });
    expect(operationTriggers[0]).toHaveAttribute("aria-expanded", "false");

    await user.click(operationTriggers[0]);

    expect(operationTriggers[0]).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("group", { name: "会话操作栏" })).toHaveLength(2);
  });

  it("未改动标题便结束编辑时不提交重命名", async () => {
    const user = userEvent.setup();
    const onRenameConversation = vi.fn();
    render(
      <ConversationSidebar
        conversations={conversations}
        currentConversationId={null}
        onCreateConversation={vi.fn()}
        onSelectConversation={vi.fn()}
        onRenameConversation={onRenameConversation}
        onToggleConversationPinned={vi.fn()}
        onDeleteConversation={vi.fn()}
      />,
    );

    await user.click(screen.getAllByRole("button", { name: "会话操作" })[0]);
    await user.click(screen.getAllByRole("button", { name: "重命名会话" })[0]);
    await user.tab();

    expect(onRenameConversation).not.toHaveBeenCalled();
  });
});
