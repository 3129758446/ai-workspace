import { useEffect, useRef, useState } from "react";
import { isDocumentReady, type DocumentListItem } from "../../api/documents";
import { isCurrentWorkspace, type WorkspaceScope } from "../../api/workspaceFetch";
import type { ChatTurnSelection } from "../../types/chat";
import { listWorkspaceContents } from "../../api/contents";
import { useDocumentCatalog } from "../../hooks/documents/useDocumentCatalog";
import styles from "../../styles/shared/Workspace.module.css";

const MAX_SELECTED_NOTES = 12;

/** 选择本轮可引用的文件或笔记。弹窗打开时才加载资料，关闭或切换空间后忽略旧笔记响应。 */
export function WorkspaceFilePicker({ scope, selectedFiles, selectedNotes, limit, disabled, onSelectFile, onSelectNote }: {
  scope: WorkspaceScope;
  selectedFiles: ChatTurnSelection["files"];
  selectedNotes: ChatTurnSelection["notes"];
  limit: number;
  disabled: boolean;
  onSelectFile: (file: DocumentListItem) => void;
  onSelectNote: (note: ChatTurnSelection["notes"][number]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<ChatTurnSelection["notes"] | "error">();
  const [notesAttempt, setNotesAttempt] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const { files, status, invalidate } = useDocumentCatalog(open);
  const readyFiles = files.filter(isDocumentReady);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void listWorkspaceContents(scope, "note", controller.signal).then((items) => {
      if (!controller.signal.aborted && isCurrentWorkspace(scope)) setNotes(items);
    }).catch(() => {
      if (!controller.signal.aborted && isCurrentWorkspace(scope)) setNotes("error");
    });
    return () => controller.abort();
  }, [open, scope, notesAttempt]);

  useEffect(() => {
    const element = dialog.current;
    if (open && element && !element.open) element.showModal();
    return () => { element?.close(); };
  }, [open]);

  return (
    <>
      <button className={styles.workspaceFileButton} type="button" disabled={disabled}
        onClick={() => { setNotes(undefined); setOpen(true); }}>空间资料</button>
      {open && <dialog ref={dialog} className={styles.workspaceDialog} aria-labelledby="workspace-file-picker-title"
        onCancel={(event) => { event.preventDefault(); setOpen(false); }}>
        <header className={styles.workspaceSettingsHeader}>
          <h2 id="workspace-file-picker-title">选择本轮资料</h2>
          <button className={styles.textButton} type="button" onClick={() => setOpen(false)}>完成</button>
        </header>
        <h3>文件</h3>
        {status === "idle" || status === "loading" ? <p role="status">正在加载资料…</p> :
          status === "error" ? <p role="status">资料读取失败。<button className={styles.textButton}
            type="button" onClick={invalidate}>重试</button></p> :
            readyFiles.length ? <ul className={styles.workspaceList}>
              {readyFiles.map((file) => {
                const checked = selectedFiles.some(({ id }) => id === file.id);
                return <li key={file.id}>
                  <label>
                    <input type="checkbox" checked={checked} disabled={!checked && selectedFiles.length >= limit}
                      onChange={() => onSelectFile(file)} /> {file.name}
                  </label>
                </li>;
              })}
            </ul> : <p>{files.length ? "当前工作空间还没有可检索的文件。" : "当前工作空间还没有资料。"}</p>}
        <h3>笔记</h3>
        {notes === undefined ? <p role="status">正在加载笔记…</p> : notes === "error" ? (
          <p role="status">笔记读取失败。<button type="button" className={styles.textButton}
            onClick={() => { setNotes(undefined); setNotesAttempt((attempt) => attempt + 1); }}>重试</button></p>
        ) : notes.length ? (
          <ul className={styles.workspaceList}>
            {notes.map(({ id, title }) => {
              const checked = selectedNotes.some((note) => note.id === id);
              return <li key={id}>
                <label>
                  <input type="checkbox" checked={checked} disabled={!checked && selectedNotes.length >= MAX_SELECTED_NOTES}
                    onChange={() => onSelectNote({ id, title })} /> {title}
                </label>
              </li>;
            })}
          </ul>
        ) : <p>当前工作空间还没有笔记。</p>}
      </dialog>}
    </>
  );
}
