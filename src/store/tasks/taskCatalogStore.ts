import { create } from "zustand";
import { fetchTasks, type WorkspaceTask } from "../../api/tasks";

interface TaskState {
  tasks: WorkspaceTask[];
  status: "idle" | "loading" | "ready" | "error";
  load: (force?: boolean) => Promise<void>;
}

let requestVersion = 0;

export const useWorkspaceTasks = create<TaskState>((set, get) => ({
  tasks: [],
  status: "idle",
  load: async (force = false) => {
    const { status } = get();
    if (!force && status !== "idle") return;
    // 手动刷新可能重叠，每次加载只允许最新请求写回当前列表。
    const version = ++requestVersion;
    if (status !== "ready") set({ status: "loading" });
    try {
      const tasks = await fetchTasks();
      if (version === requestVersion) set({ tasks, status: "ready" });
    } catch {
      if (version === requestVersion) set({ status: "error" });
    }
  },
}));

/** 切换空间时一起作废尚未返回的列表请求。 */
export function resetTaskCatalog() {
  requestVersion++;
  useWorkspaceTasks.setState({ tasks: [], status: "idle" });
}
