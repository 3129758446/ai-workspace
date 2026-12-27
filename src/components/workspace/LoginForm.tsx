import { useState, type FormEvent } from "react";
import { authenticate, type User } from "../../api/workspaces";
import styles from "../../styles/shared/Workspace.module.css";
import { PasswordField } from "./PasswordField";
import localStyles from "./LoginForm.module.css";

export function LoginForm({ onLogin }: { onLogin: (user: User) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const register = mode === "register";
  const submitLabel = register ? "注册" : "登录";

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

  function switchMode() {
    setMode(register ? "login" : "register");
    setPasswordVisible(false);
    setError("");
  }

  return (
    <main className={localStyles.page}>
      <div className={localStyles.shell}>
        <div className={localStyles.intro}>
          <div className={`${styles.accountBrand} ${localStyles.brand}`}>
            <span className={styles.brandMark} aria-hidden="true"><i /><i /><i /><i /></span>
            <strong>AI Workspace</strong>
          </div>
          <div className={localStyles.introCopy}>
            <p className={localStyles.tagline}>让想法有处可放</p>
            <p className={localStyles.description}>在一个工作空间里与 AI 对话、整理资料、跟进任务。</p>
          </div>
          <div className={localStyles.preview} aria-hidden="true">
            <div className={localStyles.previewBar}>
              <span className={localStyles.previewLights}><i /><i /><i /></span>
              学习工作空间
            </div>
            <div className={localStyles.previewBody}>
              <div className={localStyles.previewNav}>
                <span><i />AI 对话</span>
                <span><i />文档资料</span>
                <span><i />任务清单</span>
              </div>
              <div className={localStyles.previewChat}>
                <strong>整理学习笔记</strong>
                <span className={localStyles.previewPrompt}>把这份资料整理成复习提纲。</span>
                <div className={localStyles.previewAnswer}>
                  <b>AI</b>
                  <span><i /><i /><i /></span>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className={localStyles.formPane}>
          <form className={localStyles.form} aria-labelledby="login-title" onSubmit={(event) => void submit(event)}>
            <header className={localStyles.heading}>
              <h1 id="login-title">{register ? "注册账号" : "登录工作台"}</h1>
              <p>{register ? "创建账号，开启你的个人工作空间。" : "输入账号信息，继续你的工作。"}</p>
            </header>
            <div className={localStyles.fields}>
              <div className={localStyles.field}>
                <label htmlFor="login-username">用户名</label>
                <input id="login-username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required disabled={busy}
                  minLength={register ? 3 : undefined} maxLength={64} pattern={register ? "[a-zA-Z0-9._\\-]+" : undefined}
                  aria-describedby={register ? "login-username-hint" : undefined} />
                {register && <span className={localStyles.hint} id="login-username-hint">3–64 个字母、数字、点、短横线或下划线</span>}
              </div>
              <div className={localStyles.field}>
                <PasswordField label="密码" name="password" required disabled={busy}
                  visible={passwordVisible} onToggle={() => setPasswordVisible((visible) => !visible)}
                  autoComplete={register ? "new-password" : "current-password"}
                  aria-describedby={register ? "login-password-hint" : undefined} />
                {register && <span className={localStyles.hint} id="login-password-hint">8–128 个字符</span>}
              </div>
            </div>
            {error && <p role="alert" className={localStyles.error}>{error}</p>}
            <button type="submit" className={`${styles.primaryButton} ${localStyles.submit}`} disabled={busy}>
              {busy ? `正在${submitLabel}…` : submitLabel}
            </button>
            <div className={localStyles.switchMode}>
              <span>{register ? "已有账号？" : "还没有账号？"}</span>
              <button type="button" className={styles.textButton} disabled={busy} onClick={switchMode}>
                {register ? "去登录" : "创建账号"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </main>
  );
}
