import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { createWorkspaceContent, deleteWorkspaceContent, getWorkspaceContent, updateWorkspaceContent } from "../../api/contents";
import { isCurrentWorkspace, type WorkspaceScope } from "../../api/workspaceFetch";
import { CONTENT_TITLE_LIMIT, contentKinds } from "../../constants";
import actionStyles from "./ContentActions.module.css";
import contentStyles from "./ContentEditor.module.css";
import styles from "../../styles/shared/Workspace.module.css";
import type { WorkspaceContent, WorkspaceContentKind } from "../../types/contents";
import { documentHref } from "../../utils/documentHref";
import { exportWorkspaceMarkdown } from "../../utils/exportWorkspaceMarkdown";
import { workspaceContentHref } from "../../utils/workspaceContentHref";
import { MarkdownBody } from "./MarkdownBody";

export function ContentEditor({ kind, scope, initialContent }: {
  kind: WorkspaceContentKind;
  scope: WorkspaceScope;
  initialContent?: WorkspaceContent;
}) {
  const navigate = useNavigate();
  const active = useRef(false);
  const [content, setContent] = useState(initialContent);
  const [editing, setEditing] = useState(!initialContent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { label, path } = contentKinds[kind];

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function perform(operation: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await operation();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "请求失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  // 写入可以跨越页面导航。只有编辑器仍挂载且空间仍有效时才更新页面。
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const title = String(fields.get("title")).trim();
    const body = String(fields.get("body"));
    if (!title) {
      setError("请填写标题。");
      return;
    }
    await perform(async () => {
      const saved = content
        ? await updateWorkspaceContent(scope, content.id, { title, body })
        : await createWorkspaceContent(scope, { kind, title, body });
      if (!active.current || !isCurrentWorkspace(scope)) return;
      if (!content) void navigate(workspaceContentHref(kind, saved.id), { replace: true });
      setContent(saved);
      setEditing(false);
    });
  }

  return (
    <section className={styles.panel}>
      <div className={styles.panelToolbar}>
        <Link className={styles.textButton} to={path}>返回列表</Link>
        {content && !editing && (
          <div className={actionStyles.actions}>
            <button className={styles.textButton} type="button" disabled={busy} onClick={() => {
              setError("");
              setEditing(true);
            }}>编辑</button>
            <button className={styles.textButton} type="button" disabled={busy} onClick={() => void perform(async () => {
              const saved = await getWorkspaceContent(scope, content.id);
              if (!active.current || !isCurrentWorkspace(scope)) return;
              setContent(saved);
              exportWorkspaceMarkdown(saved);
            })}>导出 Markdown</button>
            <button className={styles.textButton} type="button" disabled={busy} onClick={() => {
              if (!window.confirm(`确定删除这份${label}？`)) return;
              void perform(async () => {
                await deleteWorkspaceContent(scope, content.id);
                if (active.current && isCurrentWorkspace(scope)) void navigate(path, { replace: true });
              });
            }}>删除</button>
          </div>
        )}
      </div>
      {error && <p className={actionStyles.error} role="alert">{error}</p>}
      {editing ? (
        <form className={contentStyles.editor} onSubmit={(event) => void save(event)}>
          <label>标题<input name="title" required maxLength={CONTENT_TITLE_LIMIT} defaultValue={content?.title} /></label>
          <label>正文（Markdown）
            <textarea name="body" rows={13} defaultValue={content?.body} />
          </label>
          <div className={actionStyles.actions}>
            <button type="submit" className={styles.primaryButton} disabled={busy}>{busy ? "正在保存…" : "保存"}</button>
            {content && <button type="button" className={styles.textButton} disabled={busy} onClick={() => {
              setError("");
              setEditing(false);
            }}>取消编辑</button>}
          </div>
        </form>
      ) : content && (
        <article className={contentStyles.article}>
          <h2>{content.title}</h2>
          {content.conversationId && <p className={contentStyles.origin}>
            {content.conversationAvailable ? (
              <Link className={styles.textButton} to={`/chat/${encodeURIComponent(content.conversationId)}`}>
                打开来源会话
              </Link>
            ) : "来源会话不可用"}
          </p>}
          <MarkdownBody key={content.body} body={content.body} />
          {!!content.sources.length && (
            <section className={contentStyles.sources}>
              <h3>来源</h3>
              <ol>
                {content.sources.map(({ documentId, name, chunk, available, page, version, excerpt }, index) => (
                  <li key={`${documentId}:${chunk}:${index}`}>
                    {available ? <Link className={styles.textButton}
                      to={documentHref(documentId, scope.id, page, version)}
                    >{name}</Link> : <span>{name || "文档"}（来源不可用）</span>}
                    {page ? " · 第 " + page + " 页" : " · 片段 " + chunk}
                    {excerpt && <p>{excerpt}</p>}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </article>
      )}
    </section>
  );
}
