import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getWorkspaceContent } from "../../api/contents";
import type { WorkspaceScope } from "../../api/workspaceFetch";
import { ContentEditor } from "../../components/contents/ContentEditor";
import { contentKinds } from "../../constants";
import type { WorkspaceContent, WorkspaceContentKind } from "../../types/contents";
import styles from "../../styles/shared/Workspace.module.css";

type LoadResult<T> = { data: T; error?: never } | { error: string; data?: never };

/** 用路由类型核对服务端记录，避免在笔记页面打开同一空间的成果。 */
export function ContentDetail({ scope, id, kind }: { scope: WorkspaceScope; id: string; kind: WorkspaceContentKind }) {
  const [result, setResult] = useState<LoadResult<WorkspaceContent>>();
  useEffect(() => {
    const controller = new AbortController();
    void getWorkspaceContent(scope, id, controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      setResult(data.kind === kind ? { data } : { error: "找不到该内容。" });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setResult({ error: error.message });
    });
    return () => controller.abort();
  }, [scope, id, kind]);

  if (result?.data) return <ContentEditor kind={kind} scope={scope} initialContent={result.data} />;
  return (
    <section className={styles.panel}>
      <div className={styles.panelToolbar}>
        <Link className={styles.textButton} to={contentKinds[kind].path}>返回列表</Link>
      </div>
      {result ? <p className={styles.empty} role="alert">{result.error}</p> :
        <p className={styles.empty} role="status">正在加载正文…</p>}
    </section>
  );
}
