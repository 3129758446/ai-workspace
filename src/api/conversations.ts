/**
 * 封装会话持久化的 HTTP 请求。调用方负责处理错误和保存调度。
 */

import type { ConversationDraft, ConversationListItem } from "../types/chat";
import { workspaceFetch, type WorkspaceScope } from "./workspaceFetch";

const BASE = "/local-api";

// 响应类型 
export interface ConversationListResponse {
  items: ConversationListItem[];
}

export interface ConversationDetailResponse {
  conversation: ConversationDraft;
}

// API 函数

// 获取会话列表
export async function fetchConversationList(scope?: WorkspaceScope): Promise<ConversationListResponse> {
  const response = await workspaceFetch(`${BASE}/conversation-list`, undefined, scope);
  if (!response.ok) {
    throw new Error(`Failed to load conversation list: ${response.status}`);
  }
  return response.json();
}

// 获取会话详情
export async function fetchConversation(
  id: string,
  scope?: WorkspaceScope,
): Promise<ConversationDetailResponse> {
  const response = await workspaceFetch(`${BASE}/conversations/${encodeURIComponent(id)}`, undefined, scope);
  if (!response.ok) {
    const err = new Error(`Failed to load conversation: ${response.status}`) as Error & { status: number };
    err.status = response.status;
    throw err;
  }
  return response.json();
}

// 保存会话
export async function saveRemoteConversation(
  id: string,
  conversation: ConversationDraft,
  scope?: WorkspaceScope,
): Promise<void> {
  const response = await workspaceFetch(
    `${BASE}/conversations/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversation }),
    },
    scope,
  );

  if (!response.ok) {
    throw new Error(`Failed to save conversation: ${response.status}`);
  }
}

// 重命名会话
export async function renameRemoteConversation(
  id: string,
  title: string,
  scope?: WorkspaceScope,
): Promise<void> {
  const response = await workspaceFetch(
    `${BASE}/conversations/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    },
    scope,
  );

  if (!response.ok) {
    throw new Error(`Failed to rename conversation: ${response.status}`);
  }
}

// 仅更新置顶元数据，避免列表轻量数据回写时覆盖未加载的会话详情。
export async function updateRemoteConversationPin(
  id: string,
  isPinned: boolean,
  pinnedAt: number | null,
  scope?: WorkspaceScope,
): Promise<void> {
  const response = await workspaceFetch(
    `${BASE}/conversations/${encodeURIComponent(id)}/pin`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isPinned, pinnedAt }),
    },
    scope,
  );

  if (!response.ok) {
    throw new Error(`Failed to update conversation pin: ${response.status}`);
  }
}

// 删除会话
export async function deleteRemoteConversation(id: string, scope?: WorkspaceScope): Promise<void> {
  const response = await workspaceFetch(
    `${BASE}/conversations/${encodeURIComponent(id)}`,
    { method: "DELETE" },
    scope,
  );

  // 请求结果丢失时，重试可能发现会话已删除。
  if (!response.ok && response.status !== 404) {
    throw new Error(`Failed to delete conversation: ${response.status}`);
  }
}
