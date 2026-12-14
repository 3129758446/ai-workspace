import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { fetchDocument } from "../../api/documents";
import type { WorkspaceScope } from "../../api/workspaceFetch";
import styles from "../../styles/shared/Workspace.module.css";

/** 文本预览同时兼容旧会话附件。切换条目或重试时取消上一次正文请求。 */
export function DocumentPreview({ conversationId, documentId, name, scope }: {
  conversationId: string | null; documentId: string; name: string; scope?: WorkspaceScope;
}) {
  const [preview, setPreview] = useState<{ text?: string; failed?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => panel.current?.scrollIntoView?.({ block: "nearest" }));
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchDocument(conversationId, documentId, controller.signal, scope)
      .then(({ text }) => {
        if (!controller.signal.aborted) setPreview({ text });
      })
      .catch(() => {
        if (!controller.signal.aborted) setPreview({ failed: true });
      });
    return () => controller.abort();
  }, [conversationId, documentId, attempt, scope]);

  return (
    <section ref={panel} className={`${styles.panel} ${styles.preview}`} aria-label="文档预览">
      <div className={styles.panelToolbar}>
        <h2>{name}</h2>
        <Link to="/documents" className={styles.textButton}>关闭预览</Link>
      </div>
      {!preview ? <p className={styles.empty} role="status">正在加载正文…</p> : preview.failed ? (
        <div className={styles.empty} role="status">
          文档正文读取失败。{" "}
          <button type="button" className={styles.textButton} onClick={() => {
            setPreview(null);
            setAttempt((value) => value + 1);
          }}>重试</button>
        </div>
      ) : <pre>{preview.text || "暂无可预览文本。"}</pre>}
    </section>
  );
}
