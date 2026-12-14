import { useRef, useState, type FormEvent } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { isCurrentWorkspace, type WorkspaceScope } from "../../api/workspaceFetch";
import type { UiMessage } from "../../types/chat";
import type { WorkspaceOutletContext } from "../../layouts/WorkspaceLayout";
import { CONTENT_TITLE_LIMIT, contentKinds } from "../../constants";
import { createWorkspaceContent } from "../../api/contents";
import { workspaceContentHref } from "../../utils/workspaceContentHref";
import { type WorkspaceContentKind } from "../../types/contents";
import styles from "../../styles/shared/Workspace.module.css";
import actionStyles from "../contents/ContentActions.module.css";
import contentStyles from "./SaveChatResponse.module.css";

const MAX_SAVED_SOURCES = 100;

function initialTitle(body: string) {
  const firstLine = body.split("\n").find((line) => line.trim());
  return firstLine?.replace(/^\s*#+\s+/, "").trim().slice(0, CONTENT_TITLE_LIMIT) || "聊天回答";
}

/** 将已生成的回答保存为笔记或成果，在同一请求中用独立字段保存正文和来源。 */
export function SaveChatResponse({ message, conversationId, scope }: {
  message: UiMessage;
  conversationId: string;
  scope: WorkspaceScope;
}) {
  const { conversationPersistence, refreshResources } = useOutletContext<WorkspaceOutletContext>();
  const [selected, setSelected] = useState<WorkspaceContentKind>();
  const [savedIds, setSavedIds] = useState<Partial<Record<WorkspaceContentKind, string>>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const body = message.answerText ?? message.text;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || saving.current || !isCurrentWorkspace(scope)) return;
    const title = String(new FormData(event.currentTarget).get("title")).trim();
    if (!title) {
      setError("请填写标题。");
      return;
    }
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      // 新会话的首次写入可能仍在防抖队列里。先保存会话，成果才能关联来源。
      await conversationPersistence.flushWrites();
      if (!isCurrentWorkspace(scope)) return;
      const sources = message.sources?.filter((source) => source.workspaceId === scope.id)
        .map(({ documentId, chunk, name, page, version, excerpt }) => ({ documentId, chunk, name, page, version, excerpt }));
      // Older chats may contain more references than the current save API accepts.
      const boundedSources = sources && sources.length > MAX_SAVED_SOURCES
        ? Array.from({ length: MAX_SAVED_SOURCES }, (_, index) =>
          sources[Math.round(index * (sources.length - 1) / (MAX_SAVED_SOURCES - 1))])
        : sources;
      const content = await createWorkspaceContent(scope, {
        kind: selected, title, body, conversationId, messageId: message.id, sources: boundedSources,
      });
      if (!isCurrentWorkspace(scope)) return;
      if (content.kind === "artifact") refreshResources?.();
      setSavedIds((previous) => ({ ...previous, [content.kind]: content.id }));
      setSelected(undefined);
    } catch (failure) {
      if (isCurrentWorkspace(scope)) setError(failure instanceof Error ? failure.message : "保存失败，请重试。");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  if (!body.trim()) return null;

  return (
    <div className={contentStyles.messageActions}>
      {selected ? (
        <form className={actionStyles.actions} onSubmit={(event) => void save(event)}>
          <input name="title" aria-label="保存标题" required maxLength={CONTENT_TITLE_LIMIT} defaultValue={initialTitle(body)} />
          <button className={styles.primaryButton} type="submit" disabled={busy}>
            {busy ? "正在保存…" : "确认保存"}
          </button>
          <button className={styles.textButton} type="button" disabled={busy} onClick={() => {
            setSelected(undefined);
            setError("");
          }}>取消</button>
        </form>
      ) : (
        <div className={actionStyles.actions}>
          {(["note", "artifact"] as const).map((kind) => savedIds[kind] ? (
            <Link key={kind} className={styles.textButton} to={workspaceContentHref(kind, savedIds[kind])}>
              查看{contentKinds[kind].label}
            </Link>
          ) : (
            <button key={kind} className={styles.textButton} type="button" onClick={() => setSelected(kind)}>
              保存为{contentKinds[kind].label}
            </button>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
