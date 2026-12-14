import type { UploadedTextDocument } from "../types/chat";
import { workspaceFetch, type WorkspaceScope } from "./workspaceFetch";
import { readApiJson } from "./workspaces";

export interface DocumentListItem {
  id: string;
  name: string;
  size: number;
  type: string;
  createdAt: number;
  status?: "pending" | "processing" | "ready" | "failed";
  pageCount?: number;
  error?: string;
}

export async function fetchDocuments(): Promise<DocumentListItem[]> {
  const response = await workspaceFetch("/local-api/workspace-documents");
  return (await readApiJson<{ items: DocumentListItem[] }>(response)).items;
}

export async function fetchDocument(conversationId: string | null, documentId: string, signal: AbortSignal, scope?: WorkspaceScope) {
  const path = conversationId
    ? `/local-api/documents/detail?${new URLSearchParams({ conversationId, documentId })}`
    : `/local-api/workspace-documents/${encodeURIComponent(documentId)}`;
  return readApiJson<{ text: string }>(await workspaceFetch(path, { signal, cache: "no-store" }, scope));
}

export async function deleteWorkspaceDocument(documentId: string, scope: WorkspaceScope) {
  const response = await workspaceFetch(`/local-api/workspace-documents/${encodeURIComponent(documentId)}`,
    { method: "DELETE" }, scope);
  if (!response.ok && response.status !== 404) await readApiJson(response);
}

const pdfPath = (scope: WorkspaceScope, suffix = "") =>
  "/local-api/workspaces/" + encodeURIComponent(scope.id) + "/pdfs" + suffix;

export async function uploadWorkspacePdf(file: File, scope: WorkspaceScope) {
  const response = await workspaceFetch(pdfPath(scope) + "?" + new URLSearchParams({ name: file.name }), {
    method: "POST", headers: { "Content-Type": "application/pdf" }, body: file,
  }, scope);
  return readApiJson<{ id: string }>(response);
}

export async function retryWorkspacePdf(id: string, scope: WorkspaceScope) {
  return readApiJson(await workspaceFetch(pdfPath(scope, "/" + encodeURIComponent(id) + "/retry"),
    { method: "POST" }, scope));
}

export async function fetchPdfOriginal(id: string, scope: WorkspaceScope, signal: AbortSignal, version?: string) {
  const query = version ? "?" + new URLSearchParams({ version }) : "";
  const response = await workspaceFetch(pdfPath(scope, "/" + encodeURIComponent(id) + "/original") + query,
    { signal, cache: "no-store" }, scope);
  if (!response.ok) await readApiJson(response);
  return new Uint8Array(await response.arrayBuffer());
}

export function isDocumentReady(file: DocumentListItem) {
  return file.status === undefined || file.status === "ready";
}

export async function uploadWorkspaceDocuments(files: UploadedTextDocument[], scope?: WorkspaceScope) {
  const response = await workspaceFetch("/local-api/workspace-documents", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ files }),
  }, scope);
  return readApiJson<{ items: DocumentListItem[] }>(response);
}
