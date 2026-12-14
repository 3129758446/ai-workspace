import { useEffect } from "react";
import { useWorkspaceTasks } from "../../store/tasks/taskCatalogStore";

export function useTaskCatalog(enabled: boolean) {
  const catalog = useWorkspaceTasks();
  const { load } = catalog;
  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load]);
  return catalog;
}
