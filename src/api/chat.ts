import type { ApiMessage, ChatContextMode, ChatSource, UploadedTextDocument } from "../types/chat";
import { getWorkspaceScope, workspaceFetch, type WorkspaceScope } from "./workspaceFetch";
export type { ChatSource } from "../types/chat";

export interface AvailableChatModel {
  id: string;
  label: string;
  group: string;
  supportsImages: boolean;
}

interface ModelDirectory {
  items: AvailableChatModel[];
  defaults: { text: AvailableChatModel["id"] | null; image: AvailableChatModel["id"] | null };
}

interface FailurePayload {
  error?: string | { code?: string; message?: string };
}

interface ChatStreamEvent extends FailurePayload {
  choices?: { delta?: { content?: unknown } }[];
  sources?: ChatSource[];
}

interface ChatContextOptions {
  conversationId: string;
  contextMode?: ChatContextMode;
  documentIds?: string[];
  noteIds?: string[];
  workspace?: WorkspaceScope;
  onSources?: (sources: ChatSource[]) => void;
}

export class ApiError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const modelRequests = new Map<WorkspaceScope | undefined, Promise<ModelDirectory>>();

/** 同一空间的并发读取共享进行中的请求，完成后释放记录以便下一次读取最新目录。 */
export function fetchChatModels(scope = getWorkspaceScope()): Promise<ModelDirectory> {
  const pending = modelRequests.get(scope);
  if (pending) return pending;
  const modelRequest = workspaceFetch("/local-api/chat/models", { cache: "no-store" }, scope)
    .then(async (response) => {
      if (!response.ok) throw new ApiError("无法读取服务端模型配置。", response.status);
      const directory = await response.json() as ModelDirectory;
      // Old credentials can be removed once their provider is ready on the backend.
      try {
        if (directory.items.some(({ group }) => group === "千问")) {
          localStorage.removeItem("LINGXI_API_KEY");
          localStorage.removeItem("LINGXI_API_BASE_URL");
        }
        if (directory.items.some(({ group }) => group === "DeepSeek")) {
          localStorage.removeItem("DEEPSEEK_API_KEY");
        }
      } catch {
        // Chat also runs with storage disabled.
      }
      return directory;
    })
    .finally(() => {
      modelRequests.delete(scope);
    });
  modelRequests.set(scope, modelRequest);
  return modelRequest;
}

function apiError(payload: FailurePayload | null, status?: number) {
  const error = payload?.error;
  const fallback = status === 413 ? "消息或附件过大，请减少附件后重试。" : "模型请求失败，请稍后重试。";
  return typeof error === "string"
    ? new ApiError(status === 413 ? fallback : error, status)
    : new ApiError(error?.message || fallback, status, error?.code);
}

function interruptedStream() {
  return new ApiError("模型回复中断，请重试。", undefined, "UPSTREAM_STREAM_INTERRUPTED");
}

/** 将代理截断等造成的坏帧统一转换为聊天中断错误。 */
function parseStreamEvent(data: string): ChatStreamEvent {
  let event: unknown;
  try {
    event = JSON.parse(data);
  } catch {
    throw interruptedStream();
  }
  if (!event || typeof event !== "object" || Array.isArray(event)) throw interruptedStream();
  return event as ChatStreamEvent;
}

export async function saveChatDocuments(conversationId: string, files: UploadedTextDocument[], signal: AbortSignal, scope?: WorkspaceScope) {
  const response = await workspaceFetch(`/local-api/conversations/${encodeURIComponent(conversationId)}/documents`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ files }),
    signal,
  }, scope);
  if (!response.ok) {
    throw apiError(await response.json().catch(() => null) as FailurePayload | null, response.status);
  }
}

/** 增量解码 UTF-8 并按 SSE 事件分帧。收到 [DONE] 后交付最终正文和来源。 */
export async function streamChatCompletion(
  model: AvailableChatModel["id"],
  messages: ApiMessage[],
  signal: AbortSignal,
  onDelta: (text: string) => void,
  context?: ChatContextOptions,
): Promise<string> {
  const response = await workspaceFetch("/local-api/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({
      model, messages, conversationId: context?.conversationId, workspaceId: context?.workspace?.id,
      contextMode: context?.contextMode, documentIds: context?.documentIds, noteIds: context?.noteIds,
    }),
    signal,
  }, context?.workspace);

  if (!response.ok) {
    throw apiError(await response.json().catch(() => null) as FailurePayload | null, response.status);
  }
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (!response.body || mediaType !== "text/event-stream") {
    await response.body?.cancel().catch(() => undefined);
    throw new ApiError("服务端没有返回有效的流式响应。");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  // 网络读取可能结束在一行中间。事件的多行 data 则保留到空行出现。
  let pending = "";
  let sources: ChatSource[] | undefined;
  const dataLines: string[] = [];

  try {
    while (true) {
      const chunk = await reader.read();
      pending += decoder.decode(chunk.value, { stream: !chunk.done });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const raw of lines) {
        const line = raw.replace(/\r$/, "");
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).replace(/^ /, ""));
          continue;
        }
        if (line || !dataLines.length) continue;

        const data = dataLines.join("\n");
        dataLines.length = 0;
        if (data.trim() === "[DONE]") {
          if (!text.trim()) throw interruptedStream();
          if (sources) context?.onSources?.(sources);
          return text;
        }
        const event = parseStreamEvent(data);
        if (event.error) throw apiError(event);
        if (Array.isArray(event.sources)) sources = event.sources;
        const delta = event.choices?.[0]?.delta?.content;
        if (delta != null && typeof delta !== "string") throw interruptedStream();
        if (typeof delta === "string" && delta) {
          text += delta;
          onDelta(text);
        }
      }
      if (chunk.done) throw interruptedStream();
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
