import { useState, type FormEvent } from "react";
import { authenticate, type User } from "../../api/workspaces";
import styles from "../../styles/shared/Workspace.module.css";

export function LoginForm({ onLogin }: { onLogin: (user: User) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const register = mode === "register";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      onLogin(await authenticate(mode, String(fields.get("username")).trim(), String(fields.get("password"))));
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
        <label>密码<input name="password" type="password" required maxLength={128}
          minLength={register ? 8 : undefined} autoComplete={register ? "new-password" : "current-password"} />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className={styles.primaryButton} disabled={busy}>{register ? "注册" : "登录"}</button>
        <button type="button" className={styles.textButton} disabled={busy} onClick={() => {
          setMode(register ? "login" : "register");
          setError("");
        }}>{register ? "已有账号，去登录" : "创建账号"}</button>
      </form>
    </main>
  );
}
