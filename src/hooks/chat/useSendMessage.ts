/**
 * 文件功能：封装“发送消息”完整流程，统一处理首页跳转、流式请求、历史维护与错误提示。
 * 设计思路：
 * 1. 将发送链路从 App.tsx 抽离为 hook，主组件仅负责页面编排和事件绑定。
 * 2. 发送采用“先更新 UI，再流式回填”的策略，保证用户操作即时反馈。
 * 3. 错误信息按场景分级（鉴权/限流/网络/中断），给出可执行的下一步提示。
 * 4. 通过 useCallback 固定函数引用，避免 effect 依赖因函数地址变化触发重复执行。
 */

import { useCallback } from "react";
import type { NavigateFunction } from "react-router-dom";
import { ApiError, fetchChatModels, saveChatDocuments, streamChatCompletion, type ChatSource } from "../../api/chat";
import { getWorkspaceScope, isCurrentWorkspace, type WorkspaceScope } from "../../api/workspaceFetch";
import { useChatStore } from "../../store";
import { clearStreamingMessage, useStreamingMessages } from "../../store/chat/streamingMessages";
import { defaultTurnSelection } from "../../types/chat";
import type {
  ApiMessage,
  ChatTurnSelection,
  UploadedTextDocument,
  UiMessage,
  UploadingImage,
  UploadingTextFile,
  ModelProviderMode,
} from "../../types/chat";
import { uid } from "../../utils/helpers";
import { buildUserMessageContent } from "../../utils/messageContent";
import { documentHref } from "../../utils/documentHref";
const TYPEWRITER_MAX_CHUNK = 16;
const TYPEWRITER_TAIL_START = 48;

function toUploadedTextDocument(file: UploadingTextFile): UploadedTextDocument {
  // 发送后只保存可复用的文本元数据，不保存 File 对象，避免持久化运行态资源。
  return {
    id: file.id,
    name: file.name,
    size: file.size,
    type: file.type,
    extension: file.extension,
    text: file.text,
    createdAt: file.createdAt,
  };
}

function rememberConversationDocuments(conversationId: string, files: UploadedTextDocument[]): void {
  if (!files.length) return;
  useChatStore.setState((state) => {
    const conversation = state.conversations[conversationId];
    if (!conversation) return state;
    const byId = new Map((conversation.documentFiles ?? []).map((file) => [file.id, file]));
    files.forEach((file) => byId.set(file.id, file));
    return { conversations: {
      ...state.conversations,
      [conversationId]: { ...conversation, documentFiles: [...byId.values()] },
    } };
  });
}

function appendSources(answer: string, sources: ChatSource[]): string {
  if (!sources.length) return answer;
  const links = sources.map((source, index) => {
    // 文件 ID 在空间内唯一。引用保留空间标识，避免同 ID 指向另一个空间的文件。
    const href = source.workspaceId
      ? documentHref(source.documentId, source.workspaceId, source.page, source.version)
      : "/documents?" + new URLSearchParams({ conversation: source.conversationId, file: source.documentId });
    const name = source.name.replace(/[\r\n]+/g, " ").replace(/[\\[\]<>*_]/g, "\\$&");
    return `${index + 1}. [${name}](${href}) · ${source.page ? "第 " + source.page + " 页" : "片段 " + source.chunk}`;
  });
  return `${answer}\n\n**资料来源**\n\n${links.join("\n")}`;
}

function resolveTypewriterChunkSize(backlog: number): number {
  if (backlog <= 0) {
    return 0;
  }

  // 尾部不再逐字挪动，而是随着剩余字符变少逐步提高追赶速度。
  if (backlog <= 8) {
    return backlog;
  }
  if (backlog <= 16) {
    return Math.max(4, Math.ceil(backlog / 2));
  }
  if (backlog <= TYPEWRITER_TAIL_START) {
    return Math.max(3, Math.ceil(backlog / 3));
  }

  return Math.max(1, Math.min(TYPEWRITER_MAX_CHUNK, Math.ceil(backlog / 28)));
}

/** 将累计的流文本按动画帧分批显示。停止时返回已显示的部分，尚未显示的缓冲可丢弃。 */
function createTypewriterUpdater(onText: (text: string) => void) {
  let shownText = "";
  let targetText = "";
  let frameId: number | null = null;

  const schedule = () => {
    if (frameId === null && shownText !== targetText) {
      frameId = window.requestAnimationFrame(step);
    }
  };

  const step = () => {
    frameId = null;
    const backlog = targetText.length - shownText.length;
    shownText = targetText.startsWith(shownText)
      ? targetText.slice(0, shownText.length + resolveTypewriterChunkSize(backlog))
      : targetText;
    onText(shownText);
    schedule();
  };

  return {
    push(text: string) {
      targetText = text;
      schedule();
    },
    cancel() {
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      frameId = null;
      return shownText;
    },
  };
}

interface UseSendMessageParams {
  mode: "home" | "chat"; // 当前页面模式：首页仅负责收集问题并跳转，聊天页才实际发请求
  conversationId: string | null;
  input: string; // 输入框当前文本
  modelProvider: ModelProviderMode; // 当前选中的模型模式
  isStreaming: boolean; // 当前是否在流式响应中，用于防并发发送
  uploadingImages: UploadingImage[]; // 待发送图片列表
  uploadingFiles: UploadingTextFile[]; // 待发送文本文件列表
  turnSelection?: ChatTurnSelection;
  onTurnSelectionSent?: (selection: ChatTurnSelection) => void;
  workspaceScope?: WorkspaceScope;
  navigate: NavigateFunction;
  removeUploadingImage: (conversationId: string, imageId: string) => void;
  removeUploadingFile: (conversationId: string, fileId: string) => void;
  setInput: (conversationId: string, value: string) => void;
  addUiMessage: (conversationId: string, message: UiMessage) => void;
  updateUiMessageText: (
    conversationId: string,
    messageId: string,
    text: string,
    answer?: Pick<UiMessage, "answerText" | "sources">,
  ) => void;
  pushHistory: (conversationId: string, message: ApiMessage) => void;
  removeHistoryMessage: (conversationId: string, message: ApiMessage) => void;
  setAbortController: (
    conversationId: string,
    controller: AbortController | null,
  ) => void;
  setStreaming: (conversationId: string, value: boolean) => void;
  ensureConversation: (conversationId: string) => void;
  createConversation: () => string;
}

/** 串起资料写入、模型请求和消息提交。生成成功时把回答加入模型历史，失败或停止时撤回暂存的提问。 */
export function useSendMessage({
  mode, // 当前页面模式
  conversationId, // 当前会话 ID
  input, // 输入框当前文本
  modelProvider, // 当前选中的模型模式
  isStreaming, // 当前是否在流式响应中，用于防并发发送
  uploadingImages, // 待发送图片列表
  uploadingFiles, // 待发送文本文件列表
  turnSelection = defaultTurnSelection,
  onTurnSelectionSent,
  workspaceScope,
  navigate, // 路由 navigate
  removeUploadingImage,
  removeUploadingFile,
  setInput, // 设置输入框文本
  addUiMessage, // 添加 UI 消息
  updateUiMessageText, // 更新 UI 消息文本
  pushHistory, // 添加历史消息
  removeHistoryMessage, // 移除历史消息
  setAbortController, // 设置 AbortController
  setStreaming, // 设置流式响应状态
  ensureConversation, // 确保会话存在
  createConversation, // 创建会话
}: UseSendMessageParams) {
  return useCallback(
    async (cardPrompt?: string, routeSelection?: ChatTurnSelection) => {
      const selection = routeSelection ?? turnSelection;
      const wantsContext = selection.mode !== "off";
      const selectedFiles = wantsContext ? selection.files : [];
      const selectedNotes = wantsContext ? selection.notes : [];
      const hasSelectedItems = selectedFiles.length > 0 || selectedNotes.length > 0;
      const workspace = workspaceScope ?? getWorkspaceScope();
      if (!isCurrentWorkspace(workspace)) return;
      const scopeArgs: [WorkspaceScope?] = workspace ? [workspace] : [];
      // 1. 首页只负责创建会话并跳转，不直接发请求。
      if (mode === "home") {
        // 1.1 处理卡片提示和输入框文本的合并。
        const prompt = (typeof cardPrompt === "string" ? cardPrompt : input) // 优先使用卡片提示，否则使用输入框文本
          .trim();

        if (selection.mode === "selected" && !hasSelectedItems) return;
        if (!prompt && !hasSelectedItems) {
          const nextId = createConversation();
          navigate(`/chat/${nextId}`);
          return;
        }

        const nextId = createConversation();
        navigate(`/chat/${nextId}`, {
          state: {
            draftPrompt: prompt,
            shouldAutoSend: true,
            turnSelection: selection,
          },
        });
        onTurnSelectionSent?.(selection);
        return;
      }

      const targetConversationId = conversationId || createConversation();
      ensureConversation(targetConversationId);

      // 2. 如果正在流式输出，禁止重复发送。
      if (isStreaming || useChatStore.getState().abortControllers[targetConversationId]) {
        return;
      }

      // 3. 检查是否有内容，文本和图片都为空时不触发请求。
      const draftAtSend = useChatStore.getState().conversations[targetConversationId]?.draftInput ?? input;
      const rawText = typeof cardPrompt === "string" ? cardPrompt : draftAtSend;
      const text = rawText.trim();
      const hasImages = uploadingImages.length > 0;
      const readyFiles = uploadingFiles.filter(
        (file) => file.status === "ready",
      );
      const hasSelectedContext = wantsContext && (readyFiles.length > 0 || hasSelectedItems);
      if (selection.mode === "selected" && !hasSelectedContext) return;
      if (!text && !hasImages && !hasSelectedContext) return;
      const contextMode = hasSelectedContext ? "selected" : selection.mode;

      const controller = new AbortController();
      const signal = controller.signal;
      const assistantId = uid("assistant");
      let currentUserMessage: ApiMessage | undefined;
      let clearedDraft = false;
      let receivedText = "";
      const typewriter = createTypewriterUpdater((value) => {
        useStreamingMessages.setState({ [assistantId]: value });
      });
      const stopPreview = () => { typewriter.cancel(); };
      signal.addEventListener("abort", stopPreview, { once: true });
      setAbortController(targetConversationId, controller);
      setStreaming(targetConversationId, true);

      try {
        const directory = await fetchChatModels(...scopeArgs);
        signal.throwIfAborted();
        const automatic = modelProvider === "auto";
        const modelId = automatic ? directory.defaults[hasImages ? "image" : "text"] : modelProvider;
        const model = directory.items.find(({ id }) => id === modelId);
        if (!model) {
          throw new ApiError("没有可用的服务端模型，请检查后端 API Key 或切换模型。");
        }
        if (hasImages && !model.supportsImages) {
          throw new ApiError("所选模型不支持图片，请切换到视觉模型。");
        }

        const images = [...uploadingImages];
        const files = readyFiles.map(toUploadedTextDocument);
        const question = text || (hasSelectedContext ? "请总结所选资料的内容。" : "");
        const userContent = await buildUserMessageContent(question, images);
        signal.throwIfAborted();
        if (files.length) {
          await saveChatDocuments(targetConversationId, files, signal, ...scopeArgs);
          signal.throwIfAborted();
          rememberConversationDocuments(targetConversationId, files);
        }

        const imageSummary = images.length ? `（已上传 ${images.length} 张图片）` : "";
        addUiMessage(targetConversationId, {
          id: uid("user"),
          role: "user",
          text: [text, imageSummary].filter(Boolean).join("\n"),
          attachments: files.length || selectedFiles.length
            ? [...files, ...selectedFiles].map(({ id, name, size }) => ({ id, name, size })) : undefined,
          content: Array.isArray(userContent) ? userContent.filter((item) => item.type === "image_url") : undefined,
        });

        currentUserMessage = { role: "user", content: userContent };
        pushHistory(targetConversationId, currentUserMessage);
        // 文档保存期间仍可编辑下一条消息，仅清理本次提交的草稿内容。
        const currentDraft = useChatStore.getState().conversations[targetConversationId]?.draftInput ?? draftAtSend;
        if (currentDraft === draftAtSend) {
          setInput(targetConversationId, "");
          clearedDraft = true;
        }
        addUiMessage(targetConversationId, { id: assistantId, role: "assistant", text: "" });

        const history = useChatStore.getState().conversations[targetConversationId]?.chatHistory ?? [];
        const messages = history.map((message, index) => {
          // 自动选中 DeepSeek 时不转发旧图片，但保留当轮显式上传的图片。
          const omitImages = !model.supportsImages ||
            (automatic && model.group === "DeepSeek" && index < history.length - 1);
          if (!omitImages || !Array.isArray(message.content)) return message;
          const content = message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text).join("\n");
          return { ...message, content: content || "[图片]" };
        });

        let sources: ChatSource[] = [];
        if (hasSelectedContext) {
          useStreamingMessages.setState({ [assistantId]: "正在读取资料并准备回答…" });
        }
        const documentIds = wantsContext ? [...files, ...selectedFiles].map(({ id }) => id) : [];
        const finalText = await streamChatCompletion(model.id, messages, signal, (value) => {
          if (signal.aborted) return;
          receivedText = value;
          typewriter.push(value);
        }, {
          conversationId: targetConversationId,
          contextMode,
          ...(documentIds.length ? { documentIds } : {}),
          ...(selectedNotes.length ? { noteIds: selectedNotes.map(({ id }) => id) } : {}),
          ...(workspace ? { workspace } : {}),
          onSources: (items) => { sources = items; },
        });
        signal.throwIfAborted();
        typewriter.cancel();
        updateUiMessageText(targetConversationId, assistantId, appendSources(finalText || "（未返回内容）", sources),
          { answerText: finalText, sources });
        // 完成后才移除本轮附件，失败时可使用原来的文件重试。
        for (const { id } of images) removeUploadingImage(targetConversationId, id);
        for (const { id } of files) removeUploadingFile(targetConversationId, id);
        onTurnSelectionSent?.(selection);
        pushHistory(targetConversationId, { role: "assistant", content: finalText || "（未返回内容）" });
      } catch (error) {
        const shownText = typewriter.cancel();
        if (!isCurrentWorkspace(workspace)) return;
        const stopped = signal.aborted || (error instanceof Error && error.name === "AbortError");
        const message = stopped ? "已停止生成。" : error instanceof ApiError
          ? error.message : "请求失败，请检查网络或稍后重试。";
        if (currentUserMessage) {
          removeHistoryMessage(targetConversationId, currentUserMessage);
          // 只有本轮清过的空草稿可以恢复，用户已开始写的下一条消息优先。
          const currentDraft = useChatStore.getState().conversations[targetConversationId]?.draftInput;
          if (clearedDraft && draftAtSend && currentDraft === "") setInput(targetConversationId, draftAtSend);
          const partial = stopped ? shownText : receivedText;
          const rendered = partial.trim()
            ? stopped ? partial : `> 本轮回复已中断。${message}\n\n${partial}`
            : message;
          updateUiMessageText(targetConversationId, assistantId, rendered, { answerText: "" });
        } else if (!stopped) {
          addUiMessage(targetConversationId, { id: assistantId, role: "assistant", text: message, answerText: "" });
        }
      } finally {
        signal.removeEventListener("abort", stopPreview);
        clearStreamingMessage(assistantId);
        // 旧请求结束时只清理自己的控制器，避免把后续请求的状态一起清掉。
        const activeController = useChatStore.getState().abortControllers[targetConversationId];
        if (isCurrentWorkspace(workspace) && (!activeController || activeController === controller)) {
          setAbortController(targetConversationId, null);
          setStreaming(targetConversationId, false);
        }
      }
    },
    [
      mode,
      conversationId,
      input,
      modelProvider,
      isStreaming,
      uploadingImages,
      uploadingFiles,
      turnSelection,
      onTurnSelectionSent,
      workspaceScope,
      navigate,
      removeUploadingImage,
      removeUploadingFile,
      setInput,
      addUiMessage,
      updateUiMessageText,
      pushHistory,
      removeHistoryMessage,
      setAbortController,
      setStreaming,
      ensureConversation,
      createConversation,
    ],
  );
}
