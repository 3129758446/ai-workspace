import { workspaceFetch, type WorkspaceScope } from "./workspaceFetch";
import { readApiJson } from "./workspaces";
import type { ContentFields, NewContent, WorkspaceContent, WorkspaceContentKind } from "../types/contents";

function contentPath(scope: WorkspaceScope, id?: string) {
  const base = `/local-api/workspaces/${encodeURIComponent(scope.id)}/contents`;
  return id === undefined ? base : `${base}/${encodeURIComponent(id)}`;
}

function jsonRequest(method: "POST" | "PATCH", fields: ContentFields) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields) };
}

export async function listWorkspaceContents(scope: WorkspaceScope, kind: WorkspaceContentKind, signal?: AbortSignal) {
  const response = await workspaceFetch(`${contentPath(scope)}?${new URLSearchParams({ kind })}`,
    { signal, cache: "no-store" }, scope);
  return (await readApiJson<{ items: WorkspaceContent[] }>(response)).items;
}

export async function getWorkspaceContent(scope: WorkspaceScope, id: string, signal?: AbortSignal) {
  const response = await workspaceFetch(contentPath(scope, id), { signal, cache: "no-store" }, scope);
  return (await readApiJson<{ content: WorkspaceContent }>(response)).content;
}

export async function createWorkspaceContent(scope: WorkspaceScope, fields: NewContent) {
  const response = await workspaceFetch(contentPath(scope), jsonRequest("POST", fields), scope);
  return (await readApiJson<{ content: WorkspaceContent }>(response)).content;
}

export async function updateWorkspaceContent(scope: WorkspaceScope, id: string, fields: ContentFields) {
  const response = await workspaceFetch(contentPath(scope, id), jsonRequest("PATCH", fields), scope);
  return (await readApiJson<{ content: WorkspaceContent }>(response)).content;
}

export async function deleteWorkspaceContent(scope: WorkspaceScope, id: string) {
  const response = await workspaceFetch(contentPath(scope, id), { method: "DELETE" }, scope);
  if (!response.ok) await readApiJson(response);
}
