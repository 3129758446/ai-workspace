import { useState, type FormEvent } from "react";
import { authenticate, type User } from "../../api/workspaces";
import styles from "../../styles/shared/Workspace.module.css";
import { PasswordField } from "./PasswordField";

export function LoginForm({ onLogin }: { onLogin: (user: User) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const register = mode === "register";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const password = String(fields.get("password"));
    const length = Array.from(password).length;
    if (length < 8 || length > 128) {
      setError("密码长度须为 8–128 个字符。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      onLogin(await authenticate(mode, String(fields.get("username")).trim(), password));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "登录失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className={styles.accountPage}>
      <form className={`${styles.panel} ${styles.accountCard}`} onSubmit={(event) => void submit(event)}>
        <div className={styles.accountBrand}>
          <span className={styles.brandMark} aria-hidden="true"><i /><i /><i /><i /></span>
          <strong>ai-workspace</strong>
        </div>
        <h1>{register ? "注册账号" : "登录工作台"}</h1>
        <label>用户名<input name="username" autoComplete="username" required
          minLength={register ? 3 : undefined} maxLength={64} pattern={register ? "[a-zA-Z0-9._\\-]+" : undefined} />
        </label>
        <PasswordField label="密码" name="password" required
          visible={passwordVisible} onToggle={() => setPasswordVisible((visible) => !visible)}
          autoComplete={register ? "new-password" : "current-password"} />
        {error && <p role="alert">{error}</p>}
        <button type="submit" className={styles.primaryButton} disabled={busy}>{register ? "注册" : "登录"}</button>
        <button type="button" className={styles.textButton} disabled={busy} onClick={() => {
          setMode(register ? "login" : "register");
          setPasswordVisible(false);
          setError("");
        }}>{register ? "已有账号，去登录" : "创建账号"}</button>
      </form>
    </main>
  );
}
