export interface WorkspaceScope {
  id: string;
}

let scope: WorkspaceScope | undefined;

export const SESSION_EXPIRED = "workspace-session-expired";

/** 每次进入空间都创建新的作用域，A → B → A 后也能识别第一次访问 A 时发出的请求。 */
export function activateWorkspace(id?: string) {
  scope = id ? { id } : undefined;
}

export function getWorkspaceScope() {
  return scope;
}

export function isCurrentWorkspace(requestScope: WorkspaceScope | undefined) {
  return requestScope === scope;
}

/** 使用调用方捕获的空间发送请求，只有当前空间收到 401 才通知页面会话失效。 */
export async function workspaceFetch(path: string, options?: RequestInit, requestScope = scope) {
  if (!requestScope) return options ? fetch(path, options) : fetch(path);

  const headers = new Headers(options?.headers);
  headers.set("X-Workspace-Id", requestScope.id);
  const response = await fetch(path, { ...options, headers });
  if (response.status === 401 && isCurrentWorkspace(requestScope)) {
    window.dispatchEvent(new Event(SESSION_EXPIRED));
  }
  return response;
}
