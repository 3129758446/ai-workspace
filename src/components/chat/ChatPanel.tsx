/**
 * 文件功能：聊天消息展示组件，负责用户/助手消息的渲染分流。
 * 设计思路：
 * 1. 将消息展示拆成 ChatPanel、AssistantMessage、UserMessage 三层，降低单组件复杂度。
 * 2. 助手消息使用 markdown 渲染能力，用户消息保持结构化直出，降低 XSS 风险面。
 * 3. 打字状态仅作用于最后一条助手消息，避免历史消息被误判为流式中。
 */

import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  useEffect,
  useRef,
  type ReactNode,
} from "react";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import type { UploadedTextDocument, UiMessage } from "../../types/chat";
import { useStreamingMessages } from "../../store/chat/streamingMessages";
import { scrollToBottom } from "../../utils/helpers";
// markdown 渲染和代码块增强工具函数。
import { createMarkdownPreviewRenderer, enhanceCodeBlocks, renderMarkdownToHtml } from "../../utils/markdown";
import { FileAttachmentCard } from "./FileAttachmentCard";
import { SaveChatResponse } from "./SaveChatResponse";
import type { WorkspaceScope } from "../../api/workspaceFetch";

interface ChatPanelProps {
  messages: UiMessage[];
  documentFiles?: UploadedTextDocument[];
  isStreaming: boolean;
  conversationId?: string;
  workspaceScope?: WorkspaceScope;
  scrollPositions?: Map<string, number>;
}

function restoreLegacyAttachments(messages: UiMessage[], documents: UploadedTextDocument[]) {
  if (!documents.length) return messages;

  const linkedIds = new Set(messages.flatMap(({ attachments }) => attachments?.map(({ id }) => id) ?? []));
  const unlinked = documents.filter((file) => file?.id && file.name && !linkedIds.has(file.id));
  const summaries = messages.map((message) => message.role === "user" && !message.attachments
    ? /(?:^|\n)（已上传 ([1-9]\d*) 个文件(?:，(已上传 [1-9]\d* 张图片))?）$/.exec(message.text)
    : null);
  const expectedCount = summaries.reduce((total, match) => total + Number(match?.[1] ?? 0), 0);

  // 旧版按发送顺序保存会话文档。数量不一致时保留旧消息，避免错配文件。
  if (expectedCount !== unlinked.length || !expectedCount ||
      unlinked.some(({ size }) => !Number.isFinite(size))) return messages;

  let offset = 0;
  return messages.map((message, index) => {
    const match = summaries[index];
    if (!match) return message;

    const end = offset + Number(match[1]);
    const attachments = unlinked.slice(offset, end);
    offset = end;
    const text = [message.text.slice(0, match.index), match[2] ? `（${match[2]}）` : ""]
      .filter(Boolean).join("\n");
    return { ...message, text, attachments };
  });
}

const AssistantMessage = memo(function AssistantMessage({
  text,
  actions,
}: {
  text: string;
  actions?: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [rendered, setRendered] = useState<{ text: string; html: string }>();
  const html = rendered?.text === text ? rendered.html : undefined;
  // HTML 相同时保留相同的 props，避免覆盖渲染后插入的高亮和复制按钮。
  const committedMarkup = useMemo(() => ({ __html: html ?? "" }), [html]);

  useEffect(() => {
    let current = true;
    void renderMarkdownToHtml(text).then((result) => {
      if (current) setRendered({ text, html: result });
    }).catch(() => { /* The original text remains visible. */ });
    return () => { current = false; };
  }, [text]);

  useEffect(() => {
    const container = containerRef.current;
    if (container && html !== undefined) void enhanceCodeBlocks(container);
  }, [html]);

  return (
    <div className="bubble ai">
      {html === undefined ? (
        <div className="markdown-body streaming-text">{text}</div>
      ) : (
        <div
          ref={containerRef}
          className="markdown-body"
          dangerouslySetInnerHTML={committedMarkup}
        />
      )}
      {actions}
    </div>
  );
});

const UserMessage = memo(function UserMessage({
  message,
}: {
  message: UiMessage;
}) {
  // 图片片段与正文放在气泡中，文件卡片紧接在气泡下方。
  const imageParts = (message.content || []).filter(
    (part) => part.type === "image_url",
  );
  return (
    <>
      {(message.text || imageParts.length > 0) && (
        <div className="bubble user">
          {message.text && <p className="sent-text">{message.text}</p>}
          {imageParts.length > 0 && (
            <div className="sent-image-list">
              {imageParts.map((part, index) => (
                <img
                  key={`${part.image_url.url}-${index}`}
                  className="sent-image"
                  src={part.image_url.url}
                  alt={`用户发送图片 ${index + 1}`}
                />
              ))}
            </div>
          )}
        </div>
      )}
      {!!message.attachments?.length && (
        <div className="sent-file-list">
          {message.attachments.map((file) => <FileAttachmentCard key={file.id} file={file} />)}
        </div>
      )}
    </>
  );
});

const MessageRow = memo(function MessageRow({ message, isStreaming, conversationId, workspaceScope }: {
  message: UiMessage;
  isStreaming: boolean;
  conversationId?: string;
  workspaceScope?: WorkspaceScope;
}) {
  return (
    <div className={`message-row ${message.role}`}>
      {message.role === "assistant" ? (
        <>
          <span className="avatar">AI</span>
          {isStreaming ? <StreamingMessage message={message} /> : (
            <AssistantMessage text={message.text} actions={
              workspaceScope && conversationId &&
              <SaveChatResponse message={message} conversationId={conversationId} scope={workspaceScope} />
            } />
          )}
        </>
      ) : <UserMessage message={message} />}
    </div>
  );
});

const MARKDOWN_PREVIEW_INTERVAL_MS = 100;

function StreamingMessage({ message: { id, text: initialText } }: { message: UiMessage }) {
  const text = useStreamingMessages((state) => state[id] ?? initialText);
  const [preview, setPreview] = useState<{ text: string; nodes: Node[] }>();
  const previewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const renderPreview = createMarkdownPreviewRenderer(controller.signal);
    let rendering = false;
    let timer: number | undefined;
    let lastText = "";
    let lastStart = -Infinity;
    const readText = () => useStreamingMessages.getState()[id] ?? initialText;

    function renderLatest() {
      timer = undefined;
      // 定时器触发后读取最新全文，合并等待期间到达的中间快照。
      const snapshot = readText();
      if (snapshot === lastText || !snapshot.trim()) return;

      rendering = true;
      lastText = snapshot;
      lastStart = performance.now();
      void renderPreview(snapshot).then((nodes) => {
        if (!controller.signal.aborted && readText().startsWith(snapshot)) {
          setPreview({ text: snapshot, nodes });
        }
      }).catch(() => { /* Preserve the visible preview if Markdown rendering fails. */ }).finally(() => {
        rendering = false;
        if (!controller.signal.aborted) schedule();
      });
    }

    function schedule() {
      if (rendering || timer !== undefined) return;
      const latest = readText();
      if (latest === lastText || !latest.trim()) return;
      const delay = MARKDOWN_PREVIEW_INTERVAL_MS - (performance.now() - lastStart);
      if (delay > 0) timer = window.setTimeout(renderLatest, delay);
      else renderLatest();
    }

    const unsubscribe = useStreamingMessages.subscribe((state, previous) => {
      if (state[id] !== previous[id]) schedule();
    });
    schedule();
    return () => {
      controller.abort();
      unsubscribe();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [id, initialText]);

  const formatted = preview?.nodes.length && text.startsWith(preview.text) ? preview : undefined;
  useLayoutEffect(() => {
    const container = previewRef.current;
    if (!container || !formatted) return;

    // 内容相同的已净化节点留在原位，保留用户的选区和链接焦点。
    let prefix = 0;
    while (prefix < formatted.nodes.length && container.childNodes[prefix]?.isEqualNode(formatted.nodes[prefix])) {
      prefix += 1;
    }
    while (container.childNodes.length > prefix) container.lastChild?.remove();
    if (prefix < formatted.nodes.length) {
      const suffix = document.createDocumentFragment();
      for (let index = prefix; index < formatted.nodes.length; index += 1) suffix.append(formatted.nodes[index]);
      container.append(suffix);
    }
  }, [formatted]);

  const tail = formatted ? text.slice(formatted.text.length) : text;
  return (
    <div className="bubble ai">
      {!text.trim() ? (
        <div className="markdown-body">
          <span className="typing-dots"><span /><span /><span /></span>
        </div>
      ) : (
        <>
          {formatted && <div ref={previewRef} className="markdown-body streaming-markdown" />}
          {tail && <div className="markdown-body streaming-text">{tail}</div>}
        </>
      )}
    </div>
  );
}

const VIRTUALIZE_AFTER = 30;
const BOTTOM_THRESHOLD = 48;

export const ChatPanel = memo(function ChatPanel({
  messages, documentFiles, isStreaming, conversationId, workspaceScope, scrollPositions,
}: ChatPanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  const followOutput = useRef(true);
  const [scrollMargin, setScrollMargin] = useState(0);
  const displayMessages = useMemo(
    () => documentFiles ? restoreLegacyAttachments(messages, documentFiles) : messages,
    [messages, documentFiles],
  );
  const enabled = displayMessages.length > VIRTUALIZE_AFTER;
  const getItemKey = useCallback((index: number) => displayMessages[index].id, [displayMessages]);
  const virtualizer = useWindowVirtualizer({
    count: displayMessages.length,
    enabled,
    estimateSize: () => 140,
    getItemKey,
    overscan: 6,
    gap: 18,
    scrollMargin,
  });

  useLayoutEffect(() => {
    // While pinned, the panel observer anchors to the document bottom.
    // eslint-disable-next-line react-hooks/immutability -- TanStack exposes this callback on the instance.
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) =>
      !followOutput.current && item.end <= (instance.scrollOffset ?? 0);
    return () => { virtualizer.shouldAdjustScrollPositionOnItemSizeChange = undefined; };
  }, [virtualizer]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;

    const updateMargin = () => {
      if (enabled) setScrollMargin(panel.getBoundingClientRect().top + window.scrollY);
    };
    updateMargin();
    window.addEventListener("resize", updateMargin);
    return () => window.removeEventListener("resize", updateMargin);
  }, [conversationId, enabled, displayMessages.length]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!conversationId || !panel) return;
    let lastOffset = window.scrollY;
    const scrollToEnd = () => {
      scrollToBottom("auto");
      lastOffset = window.scrollY;
    };
    const savedOffset = scrollPositions?.get(conversationId);
    followOutput.current = savedOffset === undefined;
    if (savedOffset === undefined) scrollToEnd();
    else {
      window.scrollTo({ top: savedOffset, behavior: "auto" });
      lastOffset = window.scrollY;
    }

    const trackScroll = () => {
      const offset = window.scrollY;
      const distance = document.documentElement.scrollHeight - window.innerHeight - offset;
      if (distance <= BOTTOM_THRESHOLD) followOutput.current = true;
      else if (offset < lastOffset) followOutput.current = false;
      lastOffset = offset;
      if (followOutput.current) scrollPositions?.delete(conversationId);
      else scrollPositions?.set(conversationId, offset);
    };
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
      if (followOutput.current) scrollToEnd();
    });
    observer?.observe(panel);
    window.addEventListener("scroll", trackScroll, { passive: true });
    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", trackScroll);
    };
  }, [conversationId, scrollPositions]);

  const renderRow = (message: UiMessage, index: number) => (
    <MessageRow
      key={message.id}
      message={message}
      conversationId={conversationId}
      workspaceScope={workspaceScope}
      isStreaming={isStreaming && index === displayMessages.length - 1 &&
        message.role === "assistant" && message.text === ""}
    />
  );

  return (
    <section ref={panelRef} className="chat-panel" aria-live="polite">
      {enabled ? (
        <div className="virtual-message-list" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => (
            <div
              key={item.key}
              ref={virtualizer.measureElement}
              data-index={item.index}
              className="virtual-message-item"
              style={{ transform: `translateY(${item.start - scrollMargin}px)` }}
            >
              {renderRow(displayMessages[item.index], item.index)}
            </div>
          ))}
        </div>
      ) : displayMessages.map(renderRow)}
    </section>
  );
});
