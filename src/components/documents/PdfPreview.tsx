import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { fetchPdfOriginal } from "../../api/documents";
import type { WorkspaceScope } from "../../api/workspaceFetch";
import styles from "../../styles/shared/Workspace.module.css";
import localStyles from "./PdfPreview.module.css";

GlobalWorkerOptions.workerSrc = workerUrl;

/** 预览引用版本对应的 PDF。文件下载与当前页绘制分开管理，翻页沿用已加载的文档。 */
export default function PdfPreview({ documentId, scope, version, page, onPageChange }: {
  documentId: string;
  scope: WorkspaceScope;
  version?: string;
  page: number;
  onPageChange: (page: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [error, setError] = useState("");
  const [renderedPage, setRenderedPage] = useState<number>();

  // 切换文件或引用版本时释放 PDF.js 加载任务，避免旧页覆盖当前文件。
  useEffect(() => {
    const controller = new AbortController();
    let loader: ReturnType<typeof getDocument> | undefined;
    void fetchPdfOriginal(documentId, scope, controller.signal, version).then(async (data) => {
      if (controller.signal.aborted) return;
      loader = getDocument({ data });
      const loaded = await loader.promise;
      if (!controller.signal.aborted) setPdf(loaded);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "无法打开 PDF。");
    });
    return () => {
      controller.abort();
      void loader?.destroy().catch(() => {});
    };
  }, [documentId, scope, version]);

  const shownPage = Math.min(page, pdf?.numPages ?? page);
  useEffect(() => {
    if (!pdf || !canvas.current) return;
    const surface = canvas.current;
    let disposed = false;
    let render: RenderTask | undefined;
    void pdf.getPage(shownPage).then(async (target) => {
      if (disposed) return;
      const natural = target.getViewport({ scale: 1 });
      // 限制实际绘制的像素尺寸，避免超大页面分配过多画布内存。
      const viewport = target.getViewport({ scale: Math.min(2, 1400 / Math.max(natural.width, natural.height)) });
      surface.width = Math.max(1, Math.ceil(viewport.width));
      surface.height = Math.max(1, Math.ceil(viewport.height));
      render = target.render({ canvas: surface, viewport });
      await render.promise;
      if (!disposed) {
        setError("");
        setRenderedPage(shownPage);
      }
    }).catch(() => {
      if (!disposed) setError("无法绘制此 PDF 页面。");
    });
    return () => {
      // 同一个画布会被下一页复用，先取消本次绘制并忽略迟到的结果。
      disposed = true;
      render?.cancel();
    };
  }, [pdf, shownPage]);

  return (
    <div className={localStyles.pdfReader}>
      {pdf ? (
        <div className={localStyles.pdfControls}>
          <button type="button" className={styles.textButton} disabled={shownPage <= 1}
            onClick={() => onPageChange(shownPage - 1)}>上一页</button>
          <span>第 {shownPage} / {pdf.numPages} 页</span>
          <button type="button" className={styles.textButton} disabled={shownPage >= pdf.numPages}
            onClick={() => onPageChange(shownPage + 1)}>下一页</button>
        </div>
      ) : !error && <p role="status">正在加载 PDF…</p>}
      {error && <p role="alert">{error}</p>}
      <canvas ref={canvas} hidden={Boolean(error) || !pdf || renderedPage !== shownPage}
        aria-label={"PDF 第 " + shownPage + " 页"} />
    </div>
  );
}
