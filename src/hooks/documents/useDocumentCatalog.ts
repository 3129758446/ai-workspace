import { useEffect } from "react";
import { useWorkspaceDocuments } from "../../store/documents/documentCatalogStore";

/** 资料页、选择器和概览共享目录。存在等待解析的 PDF 时才轮询状态。 */
export function useDocumentCatalog(enabled: boolean) {
  const catalog = useWorkspaceDocuments();
  const { status, revision, load, poll, files } = catalog;
  const awaitingPdf = files.some(({ status }) => status === "pending" || status === "processing");
  useEffect(() => {
    if (enabled && status === "idle") void load();
  }, [enabled, status, revision, load]);
  useEffect(() => {
    if (!enabled || status !== "ready" || !awaitingPdf) return;
    const timer = window.setInterval(() => void poll(), 1400);
    return () => window.clearInterval(timer);
  }, [enabled, status, awaitingPdf, poll]);
  return catalog;
}
