import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { listWorkspaceContents } from "../../api/contents";
import type { WorkspaceScope } from "../../api/workspaceFetch";
import { contentKinds } from "../../constants";
import type { WorkspaceContent, WorkspaceContentKind } from "../../types/contents";
import { workspaceContentHref } from "../../utils/workspaceContentHref";
import styles from "../../styles/shared/Workspace.module.css";
import contentStyles from "./WorkspaceContent.module.css";

type LoadResult<T> = { data: T; error?: never } | { error: string; data?: never };

export function ContentList({ scope, kind }: { scope: WorkspaceScope; kind: WorkspaceContentKind }) {
  const [result, setResult] = useState<LoadResult<WorkspaceContent[]>>();
  const [attempt, setAttempt] = useState(0);
  const { label } = contentKinds[kind];
  useEffect(() => {
    const controller = new AbortController();
    void listWorkspaceContents(scope, kind, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult({ data });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setResult({ error: error.message });
    });
    return () => controller.abort();
  }, [scope, kind, attempt]);

  return (
    <section className={styles.panel} aria-label={`${label}列表`}>
      {!result ? <p className={styles.empty} role="status">正在加载…</p> : result.error !== undefined ? (
        <div className={styles.empty}>
          <p role="alert">{result.error}</p>
          <button className={styles.textButton} type="button" onClick={() => {
            setResult(undefined);
            setAttempt((value) => value + 1);
          }}>重试</button>
        </div>
      ) : result.data.length ? (
        <ul className={contentStyles.list}>
          {result.data.map((item) => (
            <li key={item.id}>
              <Link to={workspaceContentHref(kind, item.id)}>
                <strong>{item.title}</strong>
                <time dateTime={new Date(item.updatedAt).toISOString()}>
                  {new Date(item.updatedAt).toLocaleString("zh-CN")}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.empty}>
          {kind === "note" ? "暂无笔记。可以新建笔记，或从聊天回答保存。" : "暂无成果。可以在聊天回答下方保存成果。"}
        </p>
      )}
    </section>
  );
}
