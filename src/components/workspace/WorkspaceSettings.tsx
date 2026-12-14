import { useEffect, useRef, useState, type FormEvent } from "react";
import type { User, Workspace, WorkspaceFields } from "../../api/workspaces";
import styles from "../../styles/shared/Workspace.module.css";

interface Props {
  user: User;
  items: Workspace[];
  selected?: string;
  onSelect: (id: string) => Promise<void>;
  onCreate: (fields: WorkspaceFields) => Promise<void>;
  onUpdate: (id: string, fields: Partial<WorkspaceFields> & { archived?: boolean }) => Promise<void>;
  onLogout: () => Promise<void>;
  onClose?: () => void;
}

const emptyFields = { name: "", description: "", learningGoal: "" };

export function WorkspaceSettings({ user, items, selected, onSelect, onCreate, onUpdate, onLogout, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [fields, setFields] = useState<WorkspaceFields>(emptyFields);
  const [editing, setEditing] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const closeable = Boolean(onClose);
  useEffect(() => {
    const element = dialog.current;
    if (closeable && element && !element.open) element.showModal();
    return () => { element?.close(); };
  }, [closeable]);

  async function run(change: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await change();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = fields.name.trim();
    if (!name) return;
    void run(async () => {
      if (editing) await onUpdate(editing, { ...fields, name });
      else await onCreate({ ...fields, name });
      setEditing(undefined);
      setFields(emptyFields);
    });
  }

  const body = (
    <>
      <header className={styles.workspaceSettingsHeader}>
        <div><h1 id="workspace-settings-title">工作空间</h1><p>{user.username}</p></div>
        <button type="button" className={styles.textButton} disabled={busy} onClick={() => void run(onLogout)}>退出登录</button>
        {onClose && <button type="button" className={styles.textButton} onClick={onClose} disabled={busy}>关闭</button>}
      </header>
      {items.length > 0 && <ul className={styles.workspaceList}>
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" className={styles.textButton} disabled={busy || Boolean(item.archivedAt)}
              onClick={() => void run(() => onSelect(item.id))} aria-current={item.id === selected ? "true" : undefined}>
              {item.name}
            </button>
            {item.id === selected && <span>当前</span>}
            {item.archivedAt && <span>已归档</span>}
            <button type="button" className={styles.textButton} disabled={busy} onClick={() => {
              setEditing(item.id);
              setFields({ name: item.name, description: item.description ?? "", learningGoal: item.learningGoal ?? "" });
              setError("");
            }}>编辑</button>
            <button type="button" className={styles.textButton} disabled={busy} onClick={() => {
              void run(() => onUpdate(item.id, { archived: !item.archivedAt }));
            }}>{item.archivedAt ? "恢复" : "归档"}</button>
          </li>
        ))}
      </ul>}
      <form className={styles.workspaceForm} onSubmit={submit}>
        <h2>{editing ? "编辑工作空间" : "新建工作空间"}</h2>
        <label>名称<input value={fields.name} required maxLength={120}
          onChange={(event) => setFields({ ...fields, name: event.target.value })} /></label>
        <label>简介<textarea rows={2} value={fields.description} maxLength={2000}
          onChange={(event) => setFields({ ...fields, description: event.target.value })} /></label>
        <label>学习目标<textarea rows={2} value={fields.learningGoal} maxLength={2000}
          onChange={(event) => setFields({ ...fields, learningGoal: event.target.value })} /></label>
        {error && <p role="alert">{error}</p>}
        <div className={styles.workspaceActions}>
          <button type="submit" className={styles.primaryButton} disabled={busy}>{editing ? "保存更改" : "创建空间"}</button>
          {editing && <button type="button" className={styles.textButton} disabled={busy} onClick={() => {
            setEditing(undefined); setFields(emptyFields);
          }}>取消编辑</button>}
        </div>
      </form>
    </>
  );

  return onClose ? (
    <dialog ref={dialog} aria-labelledby="workspace-settings-title" className={styles.workspaceDialog}
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>{body}</dialog>
  ) : <section aria-labelledby="workspace-settings-title" className={`${styles.panel} ${styles.accountCard}`}>{body}</section>;
}
