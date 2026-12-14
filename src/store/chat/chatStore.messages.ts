/**
 * 文件功能：集中管理"消息与上下文"相关动作，包括输入草稿、UI 消息和 API 历史维护。
 * 设计思路：
 * 1. UI 消息和 API 历史分轨更新，既照顾页面渲染，又保证请求上下文结构稳定。
 * 2. 将会话标题、摘要、最近更新时间的推导放在历史更新时统一触发。
 * 3. 所有消息改动都以 conversation 为边界，避免多会话之间互相污染。
 * 4. 同步更新 conversationList，保持侧边栏标题、时间和顺序始终最新。
 */

import type { ChatState, ChatStoreSet } from "./chatStore.types";
import { deriveConversationPatch, makeListItem } from "./chatStore.helpers";

export function createMessageActions(
  set: ChatStoreSet,
): Pick<
  ChatState,
  | "setDraftInput"
  | "addUiMessage"
  | "updateUiMessageText"
  | "pushHistory"
  | "removeHistoryMessage"
> {
  return {
    // 输入草稿
    setDraftInput: (id, value) =>
      set((state) => {
        const conversation = state.conversations[id];
        if (!conversation) {
          return state;
        }
        return {
          conversations: {
            ...state.conversations,
            [id]: {
              ...conversation,
              draftInput: value,
            },
          },
        };
      }),

      // 添加 UI 消息
    addUiMessage: (id, message) =>
      set((state) => {
        const conversation = state.conversations[id];
        if (!conversation) {
          return state;
        }
        const now = Date.now();
        return {
          conversations: {
            ...state.conversations,
            [id]: {
              ...conversation,
              messages: [...conversation.messages, message],
              updatedAt: now,
            },
          },
          conversationList: state.conversationList.map((item) =>
            item.id === id ? { ...item, updatedAt: now } : item,
          ),
        };
      }),

      // 更新 UI 消息文本（流式输出期间高频调用，不更新 conversationList 避免侧边栏重渲染）
    updateUiMessageText: (id, messageId, text, answer) =>
      set((state) => {
        const conversation = state.conversations[id];
        if (!conversation) {
          return state;
        }
        return {
          conversations: {
            ...state.conversations,
            [id]: {
              ...conversation,
              messages: conversation.messages.map((message) =>
                message.id === messageId ? { ...message, text, ...answer } : message,
              ),
              updatedAt: Date.now(),
            },
          },
        };
      }),

      // 添加 API 历史消息
    pushHistory: (id, message) =>
      set((state) => {
        const conversation = state.conversations[id];
        if (!conversation) {
          return state;
        }

        const nextConversation = {
          ...conversation,
          chatHistory: [...conversation.chatHistory, message],
        };

        // deriveConversationPatch 从消息内容自动推导标题和摘要。
        const patch = deriveConversationPatch(nextConversation);
        const merged = { ...nextConversation, ...patch };

        return {
          conversations: {
            ...state.conversations,
            [id]: merged,
          },
          conversationList: state.conversationList.map((item) =>
            item.id === id ? makeListItem(merged) : item,
          ),
        };
      }),

      // 移除 API 历史消息
    removeHistoryMessage: (id, target) =>
      set((state) => {
        const conversation = state.conversations[id];
        if (!conversation) {
          return state;
        }

        const index = conversation.chatHistory.lastIndexOf(target);
        if (index < 0) {
          return state;
        }

        const nextHistory = [...conversation.chatHistory];
        nextHistory.splice(index, 1);
        const nextConversation = {
          ...conversation,
          chatHistory: nextHistory,
        };
        const patch = deriveConversationPatch(nextConversation);
        const merged = { ...nextConversation, ...patch };

        return {
          conversations: {
            ...state.conversations,
            [id]: merged,
          },
          conversationList: state.conversationList.map((item) =>
            item.id === id ? makeListItem(merged) : item,
          ),
        };
      }),
  };
}
