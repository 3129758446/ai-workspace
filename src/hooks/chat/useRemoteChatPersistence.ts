/**
 * 文件功能：会话持久化 Hook，负责从后端 API 加载数据并按变更增量保存。
 * 设计思路：
 * 1. 启动时只加载侧边栏列表（轻量），避免首页加载所有消息。
 * 2. 进入聊天页时按需加载单个会话详情。
 * 3. 监听 store 变化，检测新增/修改/删除的会话，debounce 后调用对应 API。
 * 4. 加载详情后跳过首次 save（避免把刚加载的数据写回）。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  deleteRemoteConversation,
  fetchConversation,
  fetchConversationList,
  renameRemoteConversation,
  saveRemoteConversation,
  updateRemoteConversationPin,
} from "../../api/conversations";
import { useChatStore } from "../../store";
import {
  createConversationRecord,
  normalizePersistedConversation,
} from "../../store/chat/chatStore.helpers";
import type { Conversation, ConversationDraft } from "../../types/chat";
import { isCurrentWorkspace, type WorkspaceScope } from "../../api/workspaceFetch";

const SAVE_DEBOUNCE_MS = 800;
export type ConversationLoadStatus = "loading" | "missing" | "error";

// 从 Conversation 提取可持久化字段。
function partializeConversation(
  conv: Conversation,
): ConversationDraft {
  return {
    id: conv.id,
    title: conv.title,
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    draftInput: conv.draftInput,
    messages: conv.messages,
    chatHistory: conv.chatHistory,
    isPinned: conv.isPinned ?? false,
    pinnedAt: conv.pinnedAt ?? null,
  };
}

/** 会话列表先加载摘要，打开后再读取正文。本地变更由当前空间的写入队列同步。 */
export function useRemoteChatPersistence(onDocumentsChanged?: () => void, workspace?: WorkspaceScope) {
  const readyRef = useRef(false);
  const knownIdsRef = useRef<Set<string>>(new Set());
  const persistedIdsRef = useRef<Set<string> | null>(null);
  const justLoadedRef = useRef<Set<string>>(new Set());
  const lightIdsRef = useRef<Set<string>>(new Set());
  const pendingSavesRef = useRef<Map<string, () => Promise<unknown>>>(new Map());
  const savingRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const timersRef = useRef<Map<string, number>>(new Map());
  const requestsRef = useRef<Map<string, object>>(new Map());
  const catalogSnapshotsRef = useRef<Map<string, Pick<Conversation, "title" | "documentFiles">>>(new Map());
  const [detailStatuses, setDetailStatuses] = useState<Record<string, ConversationLoadStatus | undefined>>({});
  const [listStatus, setListStatus] = useState<"loading" | "ready" | "error">("loading");
  const [listAttempt, setListAttempt] = useState(0);

  const flushSave = useCallback((key: string) => {
    timersRef.current.delete(key);
    const save = pendingSavesRef.current.get(key);
    pendingSavesRef.current.delete(key);
    if (!save) return;
    // 等待同一会话的上一笔写入，防止旧快照覆盖新快照。
    const previous = savingRef.current.get(key) ?? Promise.resolve();
    const write = previous.then(save).then(() => true).catch((error) => {
      // 保留失败的最新快照供用户重试，已有更新的快照优先。
      if (savingRef.current.get(key) === write && !pendingSavesRef.current.has(key)) {
        pendingSavesRef.current.set(key, save);
      }
      console.warn(`Failed to save conversation ${key}`, error);
      return false;
    }).finally(() => {
      if (savingRef.current.get(key) === write) savingRef.current.delete(key);
    });
    savingRef.current.set(key, write);
  }, []);

  // 切空间和保存成果共用同步屏障，确保引用的会话已提交到服务器。
  const flushWrites = useCallback(async () => {
    // 等待网络请求时仍可能收到本地修改，返回前也要提交这些快照。
    while (pendingSavesRef.current.size || savingRef.current.size) {
      for (const key of pendingSavesRef.current.keys()) {
        const timer = timersRef.current.get(key);
        if (timer !== undefined) window.clearTimeout(timer);
        flushSave(key);
      }
      const results = await Promise.all(savingRef.current.values());
      if (results.includes(false)) throw new Error("会话同步失败，当前更改已保留，请重试。");
    }
  }, [flushSave]);

  // 窗口内只替换待保存的快照，保留首次触发的定时器，避免持续更新推迟写入。
  const scheduleSave = useCallback((key: string, fn: () => Promise<unknown>, immediate = false) => {
    pendingSavesRef.current.set(key, fn);
    const timer = timersRef.current.get(key);
    if (timer !== undefined) {
      if (!immediate) return;
      window.clearTimeout(timer);
    }

    timersRef.current.set(
      key,
      window.setTimeout(() => flushSave(key), immediate ? 0 : SAVE_DEBOUNCE_MS),
    );
  }, [flushSave]);

  // 同一会话只加载一份详情。合并正文时保留请求期间发生的本地改名和置顶。
  const loadConversation = useCallback((id: string) => {
    if (requestsRef.current.has(id)) return;
    const initial = useChatStore.getState().conversations[id];
    const request = {};
    requestsRef.current.set(id, request);
    setDetailStatuses((statuses) => ({ ...statuses, [id]: "loading" }));
    const isCurrentRequest = () => isCurrentWorkspace(workspace) && requestsRef.current.get(id) === request &&
      Boolean(useChatStore.getState().conversations[id]);

    void (workspace ? fetchConversation(id, workspace) : fetchConversation(id))
      .then(({ conversation }) => {
        if (!isCurrentRequest()) return;
        const updated = normalizePersistedConversation(conversation, id);
        catalogSnapshotsRef.current.set(id, { title: updated.title, documentFiles: updated.documentFiles });
        const current = useChatStore.getState().conversations[id];
        lightIdsRef.current.delete(id);
        justLoadedRef.current.add(id);
        useChatStore.setState((state) => ({
          conversations: {
            ...state.conversations,
            [id]: {
              ...updated,
              title: current.title !== initial?.title ? current.title : updated.title,
              ...(current.isPinned !== initial?.isPinned || current.pinnedAt !== initial?.pinnedAt
                ? { isPinned: current.isPinned, pinnedAt: current.pinnedAt }
                : {}),
            },
          },
        }));
        setDetailStatuses((statuses) => ({ ...statuses, [id]: undefined }));
      })
      .catch((error: Error & { status?: number }) => {
        if (!isCurrentRequest()) return;
        setDetailStatuses((statuses) => ({
          ...statuses,
          [id]: error.status === 404 ? "missing" : "error",
        }));
      })
      .finally(() => {
        if (requestsRef.current.get(id) === request) requestsRef.current.delete(id);
      });
  }, [workspace]);

  // Phase 1: 启动加载列表
  useEffect(() => {
    let cancelled = false;
    const requests = requestsRef.current;

    const load = async () => {
      try {
        const { items } = await (workspace ? fetchConversationList(workspace) : fetchConversationList());
        if (cancelled || !isCurrentWorkspace(workspace)) return;

        // 用列表项构建轻量 conversations（仅元数据，无消息/历史）。
        const lightConversations: Record<string, Conversation> = {};
        for (const item of items) {
          const conv = createConversationRecord(item.id, item.title);
          conv.createdAt = item.createdAt;
          conv.updatedAt = item.updatedAt;
          conv.isPinned = item.isPinned ?? false;
          conv.pinnedAt = item.pinnedAt ?? null;
          lightConversations[item.id] = conv;
        }

        knownIdsRef.current = new Set(items.map((i) => i.id));
        persistedIdsRef.current = new Set(knownIdsRef.current);
        lightIdsRef.current = new Set(knownIdsRef.current);
        useChatStore.setState(({ conversationList, conversations }) => {
          const localItems = conversationList.filter(({ id }) => !knownIdsRef.current.has(id));
          return {
            conversationList: [...localItems, ...items],
            conversations: { ...conversations, ...lightConversations },
          };
        });

        // Phase 1 完成后，如果路由已经设置了 currentConversationId
        // （直接导航到 /chat/:id 时路由 effect 先于列表加载完触发 switchConversation），
        // 此时 Phase 2 的 subscribe 因 readyRef=false 被跳过，需要在此补加载详情。
        const currentId = useChatStore.getState().currentConversationId;
        if (currentId && persistedIdsRef.current.has(currentId)) loadConversation(currentId);
        setListStatus("ready");
      } catch (e) {
        if (cancelled || !isCurrentWorkspace(workspace)) return;
        setListStatus("error");
        console.warn("Remote chat persistence is unavailable.", e);
      } finally {
        if (!cancelled) {
          readyRef.current = true;
        }
      }
    };

    void load();

    return () => {
      cancelled = true;
      requests.clear();
    };
  }, [loadConversation, listAttempt, workspace]);

  // Phase 2: 按需加载详情
  useEffect(() => {
    const unsub = useChatStore.subscribe((state, prevState) => {
      const id = state.currentConversationId;
      if (!isCurrentWorkspace(workspace)) return;
      if (!id || id === prevState.currentConversationId) return;
      if (!readyRef.current) return;

      // 列表已载入时，只读取服务端存在的会话。新会话要等首次 PUT 成功。
      if (persistedIdsRef.current && !persistedIdsRef.current.has(id)) return;

      // 如果内存中已有消息或历史，说明详情已加载过，跳过网络请求。
      // 这消除了切回已浏览会话时不必要的等待，是最常见的卡顿来源。
      const existing = state.conversations[id];
      if (existing && !lightIdsRef.current.has(id) &&
          (existing.messages.length > 0 || existing.chatHistory.length > 0 || existing.documentFiles?.length)) {
        return;
      }

      loadConversation(id);
    });

    return unsub;
  }, [loadConversation, workspace]);

  // Phase 3: 增量保存
  useEffect(() => {
    const scopeArgs: [WorkspaceScope?] = workspace ? [workspace] : [];
    const scheduleConversationSave = (conversation: Conversation, immediate = false) => {
      const { id } = conversation;
      scheduleSave(id, async () => {
        await saveRemoteConversation(id, partializeConversation(conversation), ...scopeArgs);
        if (!isCurrentWorkspace(workspace)) return;
        const previous = catalogSnapshotsRef.current.get(id);
        catalogSnapshotsRef.current.set(id, {
          title: conversation.title,
          documentFiles: conversation.documentFiles,
        });
        if (previous?.documentFiles !== conversation.documentFiles ||
            (conversation.documentFiles?.length && previous?.title !== conversation.title)) {
          onDocumentsChanged?.();
        }
        if (useChatStore.getState().conversations[id]) {
          persistedIdsRef.current?.add(id);
        }
      }, immediate);
    };

    const unsub = useChatStore.subscribe((state, prevState) => {
      if (!readyRef.current || !isCurrentWorkspace(workspace)) return;

      const prevIds = knownIdsRef.current;
      const currIds = new Set(state.conversationList.map((i) => i.id));

      // 新增：curr 有、prev 没有的 ID。
      // 走 PUT 而非 POST：新建会话后用户可能在 800ms 内发消息，
      // scheduleSave 会用新 timer 替换旧 timer。如果新建走 POST、修改走 PUT，
      // POST timer 被 PUT timer 替换后 PUT 因记录不存在而 404。
      // 统一走 PUT（后端 upsert）消除此竞态。
      for (const id of currIds) {
        if (!prevIds.has(id) && state.conversations[id]) {
          scheduleConversationSave(state.conversations[id]);
        }
      }

      // 删除：prev 有、curr 没有的 ID。
      for (const id of prevIds) {
        if (!currIds.has(id)) {
          persistedIdsRef.current?.delete(id);
          lightIdsRef.current.delete(id);
          requestsRef.current.delete(id);
          const pinKey = `pin:${id}`;
          const pinTimer = timersRef.current.get(pinKey);
          if (pinTimer !== undefined) window.clearTimeout(pinTimer);
          timersRef.current.delete(pinKey);
          pendingSavesRef.current.delete(pinKey);
          scheduleSave(id, async () => {
            await deleteRemoteConversation(id, ...scopeArgs);
            if (!isCurrentWorkspace(workspace)) return;
            catalogSnapshotsRef.current.delete(id);
            onDocumentsChanged?.();
          });
        }
      }

      // 修改：内容发生实质性变化的已知会话。
      // 仅 draftInput 变化不触发保存（键盘输入不应发请求），
      // 只有 messages/chatHistory/title 变化才持久化。
      for (const id of currIds) {
        const curr = state.conversations[id];
        const prev = prevState.conversations[id];
        if (!prevIds.has(id) || !curr || !prev) continue;
        const pinChanged =
          curr.isPinned !== prev.isPinned || curr.pinnedAt !== prev.pinnedAt;
        const contentChanged =
          curr.messages !== prev.messages ||
          curr.chatHistory !== prev.chatHistory ||
          curr.title !== prev.title ||
          curr.documentFiles !== prev.documentFiles;
        // 详情载入只更新内存。
        if (justLoadedRef.current.delete(id)) continue;
        if (!pinChanged && !contentChanged) {
          continue; // 仅 draftInput 等非关键字段变化，跳过
        }
        if (pinChanged) {
          scheduleSave(`pin:${id}`, async () => {
            const exists = () => isCurrentWorkspace(workspace) && Boolean(useChatStore.getState().conversations[id]);
            if (!exists()) return;
            // 首次 PUT 创建记录之后，置顶 PATCH 才能写入该记录。
            if (!persistedIdsRef.current?.has(id)) {
              if (pendingSavesRef.current.has(id)) {
                const timer = timersRef.current.get(id);
                if (timer !== undefined) window.clearTimeout(timer);
                flushSave(id);
              }
              const creation = savingRef.current.get(id);
              if (creation && !await creation && exists()) throw new Error("请先保存会话。");
            }
            if (!exists()) return;
            try {
              await updateRemoteConversationPin(id, curr.isPinned ?? false, curr.pinnedAt ?? null, ...scopeArgs);
            } catch (error) {
              // 删除可能已在服务器提交，旧的置顶请求无需继续重试。
              if (exists()) throw error;
            }
          });
        }
        if (contentChanged) {
          if (!lightIdsRef.current.has(id)) {
            scheduleConversationSave(curr, curr.documentFiles !== prev.documentFiles);
          } else if (curr.title !== prev.title) {
            // 轻量列表项没有正文，只更新标题，避免空消息清除数据库内容。
            scheduleSave(id, async () => {
              await renameRemoteConversation(id, curr.title, ...scopeArgs);
              if (isCurrentWorkspace(workspace)) onDocumentsChanged?.();
            });
          }
        }
      }

      knownIdsRef.current = currIds;
    });

    return () => {
      unsub();
      void flushWrites().catch(() => {});
    };
  }, [flushSave, flushWrites, onDocumentsChanged, scheduleSave, workspace]);

  const reloadList = () => {
    setListStatus("loading");
    setListAttempt((attempt) => attempt + 1);
  };
  return { detailStatuses, loadConversation, listStatus, reloadList, flushWrites };
}
