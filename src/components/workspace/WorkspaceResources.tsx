import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { WorkspaceScope } from "../../api/workspaceFetch";
import { documentHref } from "../../utils/documentHref";
import { useDocumentCatalog } from "../../hooks/documents/useDocumentCatalog";
import { listWorkspaceContents } from "../../api/contents";
import { workspaceContentHref } from "../../utils/workspaceContentHref";
import { type WorkspaceContent } from "../../types/contents";
import styles from "../../styles/shared/Workspace.module.css";
import localStyles from "./WorkspaceResources.module.css";

function fileLabel(name: string, type: string) {
  if (type === "application/pdf") return "PDF";
  return name.match(/\.([a-z0-9]{1,5})$/i)?.[1].toUpperCase() ?? "TXT";
}

export function WorkspaceResources({ scope, revision, onNavigate }: {
  scope: WorkspaceScope;
  revision: number;
  onNavigate?: () => void;
}) {
  const { files, status, invalidate } = useDocumentCatalog(true);
  const [artifacts, setArtifacts] = useState<WorkspaceContent[] | "error">();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void listWorkspaceContents(scope, "artifact", controller.signal).then((items) => {
      if (!controller.signal.aborted) setArtifacts(items);
    }).catch(() => {
      if (!controller.signal.aborted) setArtifacts("error");
    });
    return () => controller.abort();
  }, [scope, revision, attempt]);

  return (
    <>
      <section className={localStyles.resourceSection} aria-label="当前空间资料">
        <header className={localStyles.resourceHeading}>
          <h2>当前空间资料</h2>
          <Link to="/documents" onClick={onNavigate} aria-label="查看全部资料">全部</Link>
        </header>
        {status === "ready" ? files.length ? (
          <ul className={localStyles.resourceFiles}>
            {files.slice(0, 4).map((file) => (
              <li key={file.id}>
                <Link to={documentHref(file.id, scope.id)} onClick={onNavigate}>
                  <span className={localStyles.fileBadge} aria-hidden="true">{fileLabel(file.name, file.type)}</span>
                  <span className={localStyles.resourceFileText}>
                    <strong title={file.name}>{file.name}</strong>
                    {file.status && file.status !== "ready" && (
                      <small>{file.status === "failed" ? "解析失败" : "待解析"}</small>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : <p className={localStyles.resourceEmpty}>暂无资料。<Link to="/documents" onClick={onNavigate}>去上传</Link></p>
          : status === "error" ? <p className={localStyles.resourceEmpty}>资料读取失败。<button className={styles.textButton}
            type="button" onClick={invalidate}>重试</button></p>
            : <p className={localStyles.resourceEmpty} role="status">正在读取资料…</p>}
      </section>

      <section className={localStyles.resourceSection} aria-label="已保存成果">
        <header className={localStyles.resourceHeading}>
          <h2>已保存成果</h2>
          <Link to="/artifacts" onClick={onNavigate} aria-label="查看全部成果">全部</Link>
        </header>
        {artifacts === "error" ? <p className={localStyles.resourceEmpty}>成果读取失败。<button className={styles.textButton}
          type="button" onClick={() => setAttempt((count) => count + 1)}>重试</button></p>
          : artifacts === undefined ? <p className={localStyles.resourceEmpty} role="status">正在读取成果…</p>
            : artifacts.length ? (
              <ul className={localStyles.resourceArtifacts}>
                {artifacts.slice(0, 4).map(({ id, title }) => (
                  <li key={id}><Link to={workspaceContentHref("artifact", id)} onClick={onNavigate} title={title}>
                    <span aria-hidden="true" className={localStyles.artifactMark} />{title}
                  </Link></li>
                ))}
              </ul>
            ) : <p className={localStyles.resourceEmpty}>保存的聊天成果会显示在这里。</p>}
      </section>
    </>
  );
}
