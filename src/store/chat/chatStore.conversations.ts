/**
 * 文件功能：集中管理"会话实体"相关动作，包括创建、确保存在、切换、重命名、删除和清空。
 * 设计思路：
 * 1. 将会话生命周期操作单独收口，便于后续继续扩展搜索、归档、置顶等能力。
 * 2. 会话操作不直接耦合消息发送逻辑，只负责维护会话字典、排序列表和当前指针。
 * 3. 删除/清空会话时同时处理资源回收和请求中断，保证状态与运行时一致。
 * 4. 所有修改 conversationList 的操作在此模块统一收口。
 */

import type { ChatState, ChatStoreGet, ChatStoreSet } from "./chatStore.types";
import {
  createConversationRecord,
  makeListItem,
  revokeConversationImageUrls,
} from "./chatStore.helpers";

// 会话实体动作
export function createConversationActions(
  set: ChatStoreSet,
  get: ChatStoreGet,
): Pick<
  ChatState,
  | "createConversation"
  | "ensureConversation"
  | "switchConversation"
  | "renameConversation"
  | "toggleConversationPinned"
  | "deleteConversation"
> {
  return {
    // 创建会话
    createConversation: (options) => {
      const conversation = createConversationRecord(undefined, options?.title);
      set((state) => ({
        // 新会话默认插到顶部，保持“最近活跃优先”的侧栏顺序。
        currentConversationId: conversation.id,
        conversationList: [makeListItem(conversation), ...state.conversationList],
        conversations: {
          ...state.conversations,
          [conversation.id]: conversation,
        },
        // 新会话尚无生成请求，预设一个空占位，便于后续状态更新和请求中断逻辑统一处理。
        abortControllers: {
          ...state.abortControllers,
          [conversation.id]: null,
        },
      }));
      return conversation.id;
    },

    // 确保会话存在
    ensureConversation: (id) => {
      const existing = get().conversations[id];
      if (existing) {
        if (get().currentConversationId !== id) {
          // 路由直达或刷新恢复时，只需要把当前指针切到目标会话即可。
          set({ currentConversationId: id });
        }
        return;
      }

      const conversation = createConversationRecord(id);
      const inList = get().conversationList.some((item) => item.id === id);
      set((state) => ({
        currentConversationId: id,
        conversationList: inList
          ? state.conversationList
          : [makeListItem(conversation), ...state.conversationList],
        conversations: {
          ...state.conversations,
          [id]: conversation,
        },
        abortControllers: {
          ...state.abortControllers,
          [id]: null,
        },
      }));
    },

    // 切换会话
    switchConversation: (id) => {
      if (!get().conversations[id]) {
        // 如果目标会话尚未建档，则先补建再切换，避免页面出现空引用。
        get().ensureConversation(id);
        return;
      }
      set({ currentConversationId: id });
    },

    // 重命名会话
    renameConversation: (id, title) =>
      set((state) => {
        const conversation = state.conversations[id];
        if (!conversation) {
          return state;
        }
        if (title === conversation.title) {
          return state;
        }
        const nextTitle = title.trim() || conversation.title;
        if (nextTitle === conversation.title) {
          return state;
        }
        const now = Date.now();
        return {
          conversations: {
            ...state.conversations,
            [id]: {
              ...conversation,
              title: nextTitle,
              updatedAt: now,
            },
          },
          conversationList: state.conversationList.map((item) =>
            item.id === id
              ? { ...item, title: nextTitle, updatedAt: now }
              : item,
          ),
        };
      }),

    toggleConversationPinned: (id) =>
      set((state) => {
        const conversation = state.conversations[id];
        if (!conversation) return state;

        const isPinned = !conversation.isPinned;
        const pinnedAt = isPinned ? Date.now() : null;
        return {
          conversations: {
            ...state.conversations,
            [id]: { ...conversation, isPinned, pinnedAt },
          },
          conversationList: state.conversationList.map((item) =>
            item.id === id ? { ...item, isPinned, pinnedAt } : item,
          ),
        };
      }),

      // 删除会话
    deleteConversation: (id) =>
      set((state) => {
        const nextConversations = { ...state.conversations };
        const target = nextConversations[id];
        if (!target) {
          return state;
        }

        // 删除会话前先释放预览图 URL，避免浏览器保留无效 Blob 引用。
        revokeConversationImageUrls(target);
        delete nextConversations[id];

        const nextAbortControllers = { ...state.abortControllers };
        // 如果该会话仍在生成中，删除时同步中止请求。
        nextAbortControllers[id]?.abort();
        delete nextAbortControllers[id];

        const nextList = state.conversationList.filter(
          (item) => item.id !== id,
        );
        const nextCurrentId =
          state.currentConversationId === id
            ? nextList[0]?.id || null
            : state.currentConversationId;

        return {
          currentConversationId: nextCurrentId,
          conversationList: nextList,
          conversations: nextConversations,
          abortControllers: nextAbortControllers,
        };
      }),

  };
}
