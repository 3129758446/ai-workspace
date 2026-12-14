import { contentKinds } from "../constants";
import type { WorkspaceContentKind } from "../types/contents";

export function workspaceContentHref(kind: WorkspaceContentKind, id: string) {
  return `${contentKinds[kind].path}?${new URLSearchParams({ id })}`;
}
