import { useEffect, useState } from "react";
import { readBrowserPreference, writeBrowserPreference } from "../utils/helpers";

export const minColumnWidth = 176;
export const maxColumnWidth = 420;

export function useWorkspaceColumn(key: "navigation" | "conversations") {
  const storageKey = `ai-workspace:column:${key}`;
  const [column, setColumn] = useState<{ width?: number; collapsed: boolean }>(() => {
    const [width, collapsed] = (readBrowserPreference(storageKey) ?? "").split(",");
    const savedWidth = Number(width);
    return {
      width: savedWidth >= minColumnWidth && savedWidth <= maxColumnWidth ? Math.round(savedWidth) : undefined,
      collapsed: collapsed === "true",
    };
  });

  useEffect(() => {
    writeBrowserPreference(storageKey, `${column.width ?? ""},${column.collapsed}`);
  }, [column, storageKey]);

  return {
    ...column,
    toggle: () => setColumn((current) => ({ ...current, collapsed: !current.collapsed })),
    resize: (width: number) => setColumn((current) => current.width === width ? current : { ...current, width }),
  };
}
