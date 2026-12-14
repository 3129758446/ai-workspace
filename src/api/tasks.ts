export type TaskStatus = "pending" | "in_progress" | "completed";
export type TaskPriority = "low" | "normal" | "high";

export interface TaskDraft {
  title: string;
  description: string;
  priority: TaskPriority;
  dueAt: string | null;
}

export interface WorkspaceTask extends TaskDraft {
  id: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  remainingSeconds: number | null;
  overdueSeconds: number | null;
  overdue: boolean;
}

async function request(path = "", options?: RequestInit): Promise<Response> {
  const response = await workspaceFetch(`/local-api/tasks${path}`, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error || `任务请求失败（HTTP ${response.status}）。`);
  }
  return response;
}

function jsonRequest(method: "POST" | "PATCH", body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

export async function fetchTasks(): Promise<WorkspaceTask[]> {
  const response = await request();
  const { items } = await response.json() as { items: WorkspaceTask[] };
  return items;
}

export async function createTask(draft: TaskDraft): Promise<WorkspaceTask> {
  const response = await request("", jsonRequest("POST", draft));
  const { task } = await response.json() as { task: WorkspaceTask };
  return task;
}

export async function updateTask(id: string, patch: Partial<TaskDraft> & { status?: TaskStatus }): Promise<WorkspaceTask> {
  const response = await request(`/${encodeURIComponent(id)}`, jsonRequest("PATCH", patch));
  const { task } = await response.json() as { task: WorkspaceTask };
  return task;
}

export async function deleteTask(id: string): Promise<void> {
  await request(`/${encodeURIComponent(id)}`, { method: "DELETE" });
}

import { workspaceFetch } from "./workspaceFetch";

