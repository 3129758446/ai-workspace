import { create } from "zustand";
import { fetchDocuments, type DocumentListItem } from "../../api/documents";

interface DocumentCatalog {
  files: DocumentListItem[];
  status: "idle" | "loading" | "ready" | "error";
  revision: number;
  load: () => Promise<void>;
  poll: () => Promise<void>;
  invalidate: () => void;
}

let pollingRevision: number | undefined;

export const useWorkspaceDocuments = create<DocumentCatalog>((set, get) => ({
  files: [],
  status: "idle",
  // 每次失效或切换空间都递增，只允许同一版本的请求回填目录。
  revision: 0,
  load: async () => {
    const { status, revision } = get();
    if (status !== "idle") return;
    set({ status: "loading" });
    try {
      const files = await fetchDocuments();
      if (revision === get().revision) set({ files, status: "ready" });
    } catch {
      if (revision === get().revision) set({ status: "error" });
    }
  },
  poll: async () => {
    const { revision } = get();
    if (pollingRevision === revision) return;
    pollingRevision = revision;
    try {
      const files = await fetchDocuments();
      if (revision === get().revision) set({ files });
    } catch { /* Retain the visible state; the next poll can try again. */ }
    finally {
      // A previous space finishing its poll cannot clear the active space's marker.
      if (pollingRevision === revision) pollingRevision = undefined;
    }
  },
  invalidate: () => set(({ revision }) => ({ status: "idle", revision: revision + 1 })),
}));

export function invalidateDocumentCatalog() {
  useWorkspaceDocuments.getState().invalidate();
}

export function resetDocumentCatalog() {
  useWorkspaceDocuments.setState(({ revision }) => ({ files: [], status: "idle", revision: revision + 1 }));
}
