import { useState, type FormEvent } from "react";
import styles from "../../styles/shared/Workspace.module.css";
import { PasswordField } from "./PasswordField";

const emptyPasswords = { currentPassword: "", newPassword: "", confirmPassword: "" };
type PasswordName = keyof typeof emptyPasswords;

function validateLength(password: string, label: string) {
  if (!password) return `请输入${label}。`;
  const length = Array.from(password).length;
  if (length < 8 || length > 128) return `${label}长度须为 8–128 个字符。`;
}

export function ChangePasswordForm({ username, busy, serverError, onEdit, onSave, onCancel }: {
  username: string;
  busy: boolean;
  serverError: string;
  onEdit: () => void;
  onSave: (currentPassword: string, newPassword: string) => void;
  onCancel: () => void;
}) {
  const [passwords, setPasswords] = useState(emptyPasswords);
  const [visited, setVisited] = useState<Partial<Record<PasswordName, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [newPasswordVisible, setNewPasswordVisible] = useState(false);
  const [confirmationVisible, setConfirmationVisible] = useState(false);
  const { currentPassword, newPassword, confirmPassword } = passwords;
  const samePassword = newPassword !== "" && newPassword === currentPassword;
  const errors = {
    currentPassword: validateLength(currentPassword, "当前密码"),
    newPassword: validateLength(newPassword, "新密码") ?? (samePassword ? "新密码须与当前密码不同。" : undefined),
    confirmPassword: !confirmPassword ? "请再次输入新密码。" :
      confirmPassword !== newPassword ? "两次输入的新密码不一致。" : undefined,
  };

  function fieldError(name: PasswordName) {
    return submitted || visited[name] || (name === "newPassword" && samePassword) ? errors[name] : undefined;
  }

  function fieldProps(name: PasswordName, hint?: string) {
    const invalid = Boolean(fieldError(name));
    return {
      name, required: true, disabled: busy, value: passwords[name],
      "aria-invalid": invalid || undefined,
      "aria-describedby": [hint, invalid ? `change-password-${name}-error` : undefined].filter(Boolean).join(" ") || undefined,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        const value = event.target.value;
        setPasswords((values) => ({ ...values, [name]: value }));
        if (serverError) onEdit();
      },
      onBlur: () => setVisited((fields) => ({ ...fields, [name]: true })),
    };
  }

  function errorMessage(name: PasswordName) {
    const message = fieldError(name);
    return message && <p className={styles.passwordFieldError} role="alert" id={`change-password-${name}-error`}>{message}</p>;
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setSubmitted(true);
    const invalidField = (Object.keys(errors) as PasswordName[]).find((name) => errors[name]);
    if (invalidField) {
      const input = event.currentTarget.elements.namedItem(invalidField);
      if (input instanceof HTMLInputElement) input.focus();
      return;
    }
    if (!window.confirm("确定修改密码？修改后，其他设备需要重新登录。")) return;
    onSave(currentPassword, newPassword);
  }

  return (
    <form className={styles.workspaceForm} onSubmit={submit} noValidate>
      <input type="hidden" name="username" value={username} autoComplete="username" />
      <label>当前密码<input {...fieldProps("currentPassword")} type="password" autoComplete="current-password" autoFocus /></label>
      {errorMessage("currentPassword")}
      <PasswordField {...fieldProps("newPassword", "password-change-hint")} label="新密码" autoComplete="new-password"
        visible={newPasswordVisible} onToggle={() => setNewPasswordVisible((visible) => !visible)} />
      {errorMessage("newPassword")}
      <PasswordField {...fieldProps("confirmPassword")} label="确认新密码" autoComplete="new-password"
        visible={confirmationVisible} onToggle={() => setConfirmationVisible((visible) => !visible)} />
      {errorMessage("confirmPassword")}
      <p id="password-change-hint" className={styles.passwordChangeHint}>新密码须为 8–128 个字符。修改后，其他设备需要重新登录。</p>
      {serverError && <p role="alert" className={styles.passwordFieldError}>{serverError}</p>}
      <div className={styles.workspaceActions}>
        <button type="submit" className={styles.primaryButton} disabled={busy}>{busy ? "正在保存…" : "保存新密码"}</button>
        <button type="button" className={styles.textButton} disabled={busy} onClick={onCancel}>取消</button>
      </div>
    </form>
  );
}
