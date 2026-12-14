import { lazy, Suspense, useRef, useState, type ChangeEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { deleteWorkspaceDocument, isDocumentReady, retryWorkspacePdf,
  uploadWorkspaceDocuments, uploadWorkspacePdf, type DocumentListItem } from "../../api/documents";
import { getWorkspaceScope, isCurrentWorkspace } from "../../api/workspaceFetch";
import { createUploadingTextFile, formatFileSize, MAX_TEXT_FILE_COUNT, parseTextFile, validateTextFile } from "../../utils/fileUpload";
import { documentHref } from "../../utils/documentHref";
import { useDocumentCatalog } from "../../hooks/documents/useDocumentCatalog";
import styles from "../../styles/shared/Workspace.module.css";
import localStyles from "./DocumentsPage.module.css";
import { DocumentPreview } from "../../components/documents/DocumentPreview";

const PdfPreview = lazy(() => import("../../components/documents/PdfPreview"));
const MAX_PDF_BYTES = 15 * 1024 * 1024;
const pdfErrors: Record<string, string> = {
  encrypted: "PDF 已加密，请上传解密后的文件。",
  no_text: "没有可提取的文本。扫描件可改用带文本层的 PDF。",
  page_limit: "PDF 超过 100 页，请拆分后上传。",
  text_limit: "PDF 文本过多，请拆分后上传。",
  complex: "PDF 页面内容过于复杂，请拆分或重新导出。",
  timeout: "PDF 解析超时，可以重试。",
  missing: "原文件缺失，请重新上传。",
  version_mismatch: "PDF 原件与记录的版本不一致，请恢复匹配的原件或重新上传。",
  invalid: "PDF 无法读取，请检查文件后重试。",
};

export function DocumentsPage() {
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const deleteInProgress = useRef(false);
  const uploadInput = useRef<HTMLInputElement>(null);
  const { files, status, invalidate } = useDocumentCatalog(true);
  const scope = getWorkspaceScope();
  const conversationId = params.get("conversation");
  const fileId = params.get("file");
  const sourceWorkspace = params.get("workspace");
  const version = params.get("version") ?? undefined;
  const requestedPage = Number(params.get("page"));
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  // 文档 ID 在空间内唯一。旧链接可以继续读取，但明确标注空间的链接只能在来源空间解析。
  const wrongWorkspace = sourceWorkspace !== null && sourceWorkspace !== scope?.id;
  const term = query.trim().toLowerCase();
  const visibleFiles = files.filter((file) => file.name.toLowerCase().includes(term));
  const selected = status === "ready" && files.find((file) => file.id === fileId);

  // 页码写进 URL，翻页时保留文档 ID、来源空间和版本。
  function goToPdfPage(next: number) {
    const updated = new URLSearchParams(params);
    updated.set("page", String(next));
    setParams(updated);
  }

  async function retry(file: DocumentListItem) {
    if (!scope || retrying) return;
    setRetrying(true);
    setUploadError("");
    try {
      await retryWorkspacePdf(file.id, scope);
      if (isCurrentWorkspace(scope)) invalidate();
    } catch (error) {
      if (isCurrentWorkspace(scope)) setUploadError(error instanceof Error ? error.message : "重试失败。");
    } finally {
      setRetrying(false);
    }
  }

  // 文本在浏览器内提取并批量提交，PDF 原件逐份提交给服务端解析。
  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const batch = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (!batch.length) return;
    setUploadError("");
    if (batch.length > MAX_TEXT_FILE_COUNT) {
      setUploadError(`每次最多上传 ${MAX_TEXT_FILE_COUNT} 个文件。`);
      return;
    }
    setUploading(true);
    try {
      const isPdf = (file: File) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);
      const pdfs = batch.filter(isPdf);
      const oversized = pdfs.find((file) => file.size > MAX_PDF_BYTES);
      if (oversized) throw new Error(oversized.name + "：PDF 文件不能超过 15 MB。");
      if (pdfs.length && !scope) throw new Error("请先选择工作空间。");
      const documents = await Promise.all(batch.filter((file) => !isPdf(file)).map(async (file) => {
        const error = validateTextFile(file);
        if (error) throw new Error(`${file.name}：${error}`);
        const { id, name, size, type, extension, createdAt } = createUploadingTextFile(file);
        return { id, name, size, type, extension, createdAt, text: await parseTextFile(file) };
      }));
      if (!isCurrentWorkspace(scope)) return;
      if (documents.length) await uploadWorkspaceDocuments(documents, scope);
      if (scope) {
        for (const pdf of pdfs) {
          if (!isCurrentWorkspace(scope)) return;
          await uploadWorkspacePdf(pdf, scope);
        }
      }
    } catch (error) {
      if (isCurrentWorkspace(scope)) setUploadError(error instanceof Error ? error.message : "文档上传失败，请重试。");
    } finally {
      // 批次可能部分成功，重新读取资料列表以反映服务端已经接收的文件。
      if (isCurrentWorkspace(scope)) invalidate();
      setUploading(false);
    }
  }

  async function remove(file: DocumentListItem) {
    if (!scope || !isCurrentWorkspace(scope) || deleteInProgress.current) return;
    if (!window.confirm(`确定删除“${file.name}”？删除后，此文档的引用将不可用。`)) return;
    deleteInProgress.current = true;
    setDeleting(true);
    setDeleteError("");
    try {
      await deleteWorkspaceDocument(file.id, scope);
      if (isCurrentWorkspace(scope)) invalidate();
    } catch (error) {
      if (isCurrentWorkspace(scope)) setDeleteError(error instanceof Error ? error.message : "文档删除失败，请重试。");
    } finally {
      deleteInProgress.current = false;
      setDeleting(false);
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.pageHeading}>
        <div><h1>文档资料</h1><p>上传到当前工作空间后，可在不同会话中引用。支持文本文件和带文本层的 PDF。</p></div>
        <input ref={uploadInput} type="file" aria-label="选择文档" hidden multiple
          accept=".pdf,application/pdf,.txt,.md,.markdown,.json,.csv,.log,.js,.ts,.tsx,.jsx,.css,.html,.xml,.yaml,.yml,text/*,application/json"
          onChange={(event) => void upload(event)} />
        <button type="button" className={styles.primaryButton} disabled={uploading}
          onClick={() => uploadInput.current?.click()}>{uploading ? "正在上传…" : "上传文档"}</button>
      </div>
      {uploadError && <p className={styles.empty} role="alert">{uploadError}</p>}
      {deleteError && <p className={styles.empty} role="alert">{deleteError}</p>}
      {fileId && wrongWorkspace && <p className={styles.empty} role="status">此文档属于其他工作空间。切换到来源空间后再打开。</p>}
      <section className={styles.panel} aria-label="文档列表">
        <div className={styles.panelToolbar}>
          <input type="search" aria-label="筛选文档" placeholder="搜索文件名"
            value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>
        {status === "idle" || status === "loading" ? <p className={styles.empty} role="status">正在加载文档…</p> :
          status === "error" ? (
            <div className={styles.empty} role="status">
              文档列表读取失败。{" "}
              <button type="button" className={styles.textButton} onClick={invalidate}>重试</button>
            </div>
          ) : visibleFiles.length ? (
            <table className={localStyles.table}>
              <thead><tr><th scope="col">文件名</th><th scope="col">大小</th><th scope="col">操作</th></tr></thead>
              <tbody>
                {visibleFiles.map((file) => (
                  <tr key={file.id}>
                    <td className={localStyles.fileName}>
                      {file.name}
                      {file.status && <small className={localStyles.pdfStatus}>
                        {file.status === "ready" ? "可检索 · " + file.pageCount + " 页"
                          : file.status === "pending" ? "待处理"
                            : file.status === "processing" ? "解析中"
                              : pdfErrors[file.error ?? ""] ?? "PDF 解析失败。"}
                      </small>}
                    </td>
                    <td>{formatFileSize(file.size)}</td>
                    <td>
                      {isDocumentReady(file) && <Link className={styles.textButton}
                        to={documentHref(file.id, scope?.id)} aria-label={"预览 " + file.name}>预览</Link>}
                      {file.status === "failed" && <button type="button" className={styles.textButton}
                        disabled={retrying} onClick={() => void retry(file)}>重试解析</button>}
                      <button type="button" className={styles.textButton} disabled={deleting} aria-label={`删除 ${file.name}`}
                        onClick={() => void remove(file)}>删除</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className={styles.empty}>
            {term ? "没有匹配的文档" : "暂无文档。"}
          </p>}
      </section>
      {fileId && !wrongWorkspace && selected && selected.status === "ready" && scope && (
        <section className={`${styles.panel} ${styles.preview}`} aria-label="PDF 预览">
          <div className={styles.panelToolbar}>
            <h2>{selected.name}</h2>
            <Link to="/documents" className={styles.textButton}>关闭预览</Link>
          </div>
          <Suspense fallback={<p role="status">正在加载阅读器…</p>}>
            <PdfPreview key={fileId + ":" + version} documentId={fileId} scope={scope}
              version={version} page={page} onPageChange={goToPdfPage} />
          </Suspense>
        </section>
      )}
      {fileId && !wrongWorkspace && selected && selected.status && selected.status !== "ready" &&
        <p className={styles.empty} role="status">PDF 暂不可预览，请查看列表中的解析状态。</p>}
      {fileId && !wrongWorkspace && ((selected && !selected.status) || (conversationId && !selected)) && <DocumentPreview key={`${conversationId}:${fileId}`}
        conversationId={conversationId} documentId={fileId} name={selected && !conversationId ? selected.name : "文档正文"} scope={scope} />}
      {status === "ready" && fileId && !wrongWorkspace && !conversationId && !selected &&
        <p className={styles.empty} role="status">找不到该文档。</p>}
    </main>
  );
}
