import { SESSION_EXPIRED } from "./workspaceFetch";

let pendingPasswordChange: Promise<void> | undefined;

export interface User {
  id: string;
  username: string;
}

export interface WorkspaceFields {
  name: string;
  description: string;
  learningGoal: string;
}

export interface Workspace extends WorkspaceFields {
  id: string;
  archivedAt: string | null;
}

export async function readApiJson<T>(response: Response): Promise<T> {
  if (response.ok) return response.json();
  const body = await response.json().catch(() => null) as {
    error?: string | { message?: string };
    detail?: string;
  } | null;
  const message = typeof body?.error === "string" ? body.error : body?.error?.message;
  throw new Error(message || (typeof body?.detail === "string" && body.detail) ||
    `请求失败（HTTP ${response.status}）。`);
}

function jsonRequest(method: "POST" | "PATCH", body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

export async function getSession(signal: AbortSignal): Promise<User | null> {
  // 已发出的请求可能仍携带旧 Cookie，等改密响应处理完成再复查会话。
  await pendingPasswordChange?.catch(() => {});
  const response = await fetch("/local-api/auth/me", { signal, cache: "no-store" });
  if (response.status === 401) return null;
  return (await readApiJson<{ user: User }>(response)).user;
}

export async function authenticate(mode: "login" | "register", username: string, password: string) {
  const response = await fetch(`/local-api/auth/${mode}`, jsonRequest("POST", { username, password }));
  return (await readApiJson<{ user: User }>(response)).user;
}

export async function endSession() {
  const response = await fetch("/local-api/auth/logout", { method: "POST" });
  if (!response.ok && response.status !== 401) await readApiJson(response);
}

export function changeAccountPassword(currentPassword: string, newPassword: string) {
  const request = fetch("/local-api/auth/password", jsonRequest("PATCH", { currentPassword, newPassword })).then(async (response) => {
    if (response.status === 401) window.dispatchEvent(new Event(SESSION_EXPIRED));
    if (response.status === 404 || response.status === 405) {
      throw new Error("修改密码接口不可用，请更新并重启后端服务后重试。");
    }
    if (!response.ok) await readApiJson(response);
  });
  pendingPasswordChange = request;
  const clear = () => {
    if (pendingPasswordChange === request) pendingPasswordChange = undefined;
  };
  void request.then(clear, clear);
  return request;
}

export async function listWorkspaces(signal: AbortSignal) {
  const response = await fetch("/local-api/workspaces", { signal, cache: "no-store" });
  if (response.status === 401 && !signal.aborted) window.dispatchEvent(new Event(SESSION_EXPIRED));
  return (await readApiJson<{ items: Workspace[] }>(response)).items;
}

export async function createWorkspace(fields: WorkspaceFields) {
  const response = await fetch("/local-api/workspaces", jsonRequest("POST", fields));
  return (await readApiJson<{ workspace: Workspace }>(response)).workspace;
}

export async function updateWorkspace(id: string, fields: Partial<WorkspaceFields> & { archived?: boolean }) {
  const response = await fetch(`/local-api/workspaces/${encodeURIComponent(id)}`, jsonRequest("PATCH", fields));
  return (await readApiJson<{ workspace: Workspace }>(response)).workspace;
}

