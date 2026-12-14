import { Link, useOutletContext, useSearchParams } from "react-router-dom";
import { contentKinds } from "../../constants";
import type { WorkspaceOutletContext } from "../../layouts/WorkspaceLayout";
import type { WorkspaceContentKind } from "../../types/contents";
import { ContentEditor } from "../../components/contents/ContentEditor";
import styles from "../../styles/shared/Workspace.module.css";
import { ContentDetail } from "./ContentDetail";
import { ContentList } from "./ContentList";

/** 由 URL 决定列表、详情或新建状态。详情以内容 ID 为 key，切换条目时重建编辑草稿。 */
export function WorkspaceContentPage({ kind }: { kind: WorkspaceContentKind }) {
  const { scope } = useOutletContext<WorkspaceOutletContext>();
  const [params] = useSearchParams();
  const id = params.get("id");
  const creating = kind === "note" && params.has("new");
  const { path, label } = contentKinds[kind];

  return (
    <main className={styles.page}>
      <div className={styles.pageHeading}>
        <h1>{label}</h1>
        {kind === "note" && !creating &&
          <Link className={styles.primaryButton} to={`${path}?new`}>新建笔记</Link>}
      </div>
      {creating ? (
        <ContentEditor key="new" kind={kind} scope={scope} />
      ) : id ? (
        <ContentDetail key={`${kind}:${id}`} scope={scope} id={id} kind={kind} />
      ) : (
        <ContentList key={kind} scope={scope} kind={kind} />
      )}
    </main>
  );
}
