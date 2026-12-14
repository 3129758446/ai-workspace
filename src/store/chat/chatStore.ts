/**
 * 文件功能：多会话聊天状态中心（Zustand），统一管理 UI 状态、会话状态。
 * 设计思路：
 * 1. 将状态定义、动作分组、辅助函数拆分到独立模块，降低单文件复杂度。
 * 2. `chatStore.ts` 只负责组合初始状态与各功能组，形成统一的 store 入口。
 * 3. 持久化由 useRemoteChatPersistence hook 通过 API 接管，不再使用 Zustand persist 中间件。
 * 4. 通过 window 复用 store 实例，HMR 热更新时数据不丢失。
 */

import { create } from "zustand";
import { createConversationActions } from "./chatStore.conversations";
import { DEFAULT_MODEL_PROVIDER, DEFAULT_THEME } from "./chatStore.helpers";
import { createMessageActions } from "./chatStore.messages";
import { createRuntimeActions } from "./chatStore.runtime";
import type { ChatState } from "./chatStore.types";
import { createUploadActions } from "./chatStore.uploads";

function createStore() {
  return create<ChatState>()((set, get) => ({
    theme: DEFAULT_THEME,
    modelProvider: DEFAULT_MODEL_PROVIDER,
    currentConversationId: null,
    conversationList: [],
    conversations: {},
    abortControllers: {},

    ...createRuntimeActions(set),
    ...createConversationActions(set, get),
    ...createMessageActions(set),
    ...createUploadActions(set),
  }));
}

// HMR 热更新时复用旧 store 实例，保留内存中的会话数据。
// 注：action 函数改动仍需硬刷新，因闭包在旧实例中。
const STORE_KEY = "__chat_store__";
const existing =
  typeof window !== "undefined"
    ? (window as unknown as Record<string, unknown>)[STORE_KEY]
    : undefined;

export const useChatStore =
  (existing as ReturnType<typeof createStore>) || createStore();

if (typeof window !== "undefined" && !existing) {
  (window as unknown as Record<string, unknown>)[STORE_KEY] = useChatStore;
}
