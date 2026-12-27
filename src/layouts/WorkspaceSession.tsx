import { useEffect, useRef, useState } from "react";
import { Navigate, Outlet, useLocation, useMatch, useNavigate, useOutletContext, type Path } from "react-router-dom";
import { activateWorkspace, getWorkspaceScope, SESSION_EXPIRED } from "../api/workspaceFetch";
import {
  createWorkspace, endSession, getSession, listWorkspaces, updateWorkspace,
  type User, type Workspace,
} from "../api/workspaces";
import { useChatStore } from "../store";
import { revokeConversationImageUrls } from "../store/chat/chatStore.helpers";
import { useStreamingMessages } from "../store/chat/streamingMessages";
import { resetDocumentCatalog } from "../store/documents/documentCatalogStore";
import { resetTaskCatalog } from "../store/tasks/taskCatalogStore";
import { readBrowserPreference, writeBrowserPreference } from "../utils/helpers";
import { WorkspaceLayout } from "./WorkspaceLayout";
import { WorkspaceSettings } from "../components/workspace/WorkspaceSettings";
import styles from "../styles/shared/Workspace.module.css";
import { LoginForm } from "../components/workspace/LoginForm";

/** 先更新作用域以作废旧响应，再中止生成、释放预览 URL 并重置空间相关状态。 */
function changeWorkspace(id?: string) {
  activateWorkspace(id);
  const { conversations, abortControllers } = useChatStore.getState();
  Object.values(abortControllers).forEach((controller) => controller?.abort());
  Object.values(conversations).forEach(revokeConversationImageUrls);
  useChatStore.setState({ currentConversationId: null, conversations: {}, conversationList: [], abortControllers: {} });
  useStreamingMessages.setState({}, true);
  resetDocumentCatalog();
  resetTaskCatalog();
}

function AccountWorkspaces({ user, onLogout }: { user: User; onLogout: () => void }) {
  const navigate = useNavigate();
  const [items, setItems] = useState<Workspace[] | null>(null);
  const [selected, setSelected] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const flushWritesRef = useRef<(() => Promise<void>) | null>(null);
  const mounted = useRef(false);
  const preferenceKey = `AI_WORKSPACE_RECENT:${user.id}`;
  const active = items?.find((item) => item.id === selected && !item.archivedAt);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void listWorkspaces(controller.signal).then((workspaces) => {
      if (controller.signal.aborted) return;
      const recent = readBrowserPreference(preferenceKey);
      const available = workspaces.filter((item) => !item.archivedAt);
      const next = (available.find(({ id }) => id === recent) ?? available[0])?.id;
      changeWorkspace(next);
      setItems(workspaces);
      setSelected(next);
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setLoadError(error.message);
    });
    return () => controller.abort();
  }, [attempt, preferenceKey]);

  // 先停止生成，随后把待提交的会话写入服务器。同步失败时保留当前空间供重试。
  async function prepareToLeave() {
    Object.values(useChatStore.getState().abortControllers).forEach((controller) => controller?.abort());
    await flushWritesRef.current?.();
  }

  async function select(id?: string) {
    if (id === selected) return;
    await prepareToLeave();
    if (!mounted.current) return;
    changeWorkspace(id);
    setSelected(id);
    writeBrowserPreference(preferenceKey, id ?? null);
    void navigate("/", { replace: true });
  }

  const settings = (
    <WorkspaceSettings
      user={user}
      items={items ?? []}
      selected={selected}
      onSelect={async (id) => { await select(id); setSettingsOpen(false); }}
      onCreate={async (fields) => {
        await prepareToLeave();
        if (!mounted.current) return;
        const workspace = await createWorkspace(fields);
        if (!mounted.current) return;
        setItems((current) => [...(current ?? []), workspace]);
        await select(workspace.id);
        setSettingsOpen(false);
      }}
      onUpdate={async (id, fields) => {
        if (fields.archived && selected === id) await prepareToLeave();
        if (!mounted.current) return;
        const updated = await updateWorkspace(id, fields);
        if (!mounted.current) return;
        const next = items?.map((item) => item.id === id ? updated : item) ?? [];
        setItems(next);
        if (updated.archivedAt && selected === id) await select(next.find((item) => !item.archivedAt)?.id);
        else if (!selected && !updated.archivedAt) await select(id);
      }}
      onLogout={async () => { await prepareToLeave(); await endSession(); if (mounted.current) onLogout(); }}
      onClose={active ? () => setSettingsOpen(false) : undefined}
    />
  );

  if (!items) return (
    <main className={styles.accountPage}>
      <div className={styles.accountCard}>
        <p role="status">{loadError || "正在加载工作空间…"}</p>
        {loadError && <button className={styles.textButton} type="button" onClick={() => {
          setLoadError("");
          setAttempt((value) => value + 1);
        }}>重试</button>}
      </div>
    </main>
  );

  const scope = getWorkspaceScope();
  return (
    <>
      {active && scope ? (
        <WorkspaceLayout key={scope.id} scope={scope} workspaceName={active.name}
          workspaces={items.filter((item) => !item.archivedAt)} onSelectWorkspace={select}
          flushWritesRef={flushWritesRef} onOpenSettings={() => setSettingsOpen(true)} />
      ) : <main className={styles.accountPage}>{settings}</main>}
      {active && settingsOpen && settings}
    </>
  );
}

export function WorkspaceSession() {
  const [session, setSession] = useState<User | null | "signed-out">();
  const user = session === "signed-out" ? null : session;
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const location = useLocation();
  const loginRoute = useMatch("/login");

  useEffect(() => {
    const controller = new AbortController();
    void getSession(controller.signal).then((account) => {
      if (!controller.signal.aborted) setSession(account);
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setLoadError(error.message);
    });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (!user) return;
    let verification: AbortController | undefined;
    const verifySession = () => {
      if (verification) return;
      const controller = new AbortController();
      verification = controller;
      void getSession(controller.signal).then((account) => {
        if (controller.signal.aborted || account?.id === user.id) return;
        changeWorkspace();
        setSession(account);
      }).catch(() => {}).finally(() => { verification = undefined; });
    };
    window.addEventListener(SESSION_EXPIRED, verifySession);
    return () => {
      verification?.abort();
      window.removeEventListener(SESSION_EXPIRED, verifySession);
    };
  }, [user]);

  if (user) {
    if (loginRoute) {
      const state = location.state as { returnTo?: Path } | null;
      return <Navigate to={state?.returnTo ?? "/"} replace />;
    }
    return <AccountWorkspaces key={user.id} user={user} onLogout={() => {
      changeWorkspace();
      setSession("signed-out");
    }} />;
  }
  if (user === null) {
    if (loginRoute) return <Outlet context={setSession} />;
    const { pathname, search, hash } = location;
    return <Navigate to="/login" replace state={session === "signed-out" ? null : { returnTo: { pathname, search, hash } }} />;
  }
  return (
    <main className={styles.accountPage}>
      <div className={styles.accountCard}>
        <p role="status">{loadError || "正在恢复登录状态…"}</p>
        {loadError && <button className={styles.textButton} type="button" onClick={() => {
          setLoadError("");
          setAttempt((value) => value + 1);
        }}>重试</button>}
      </div>
    </main>
  );
}

export function WorkspaceLogin() {
  const onLogin = useOutletContext<(user: User) => void>();
  return <LoginForm onLogin={onLogin} />;
}
