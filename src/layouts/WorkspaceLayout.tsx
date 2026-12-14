import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { Link, matchPath, Outlet, useLocation } from "react-router-dom";
import { useRemoteChatPersistence } from "../hooks/chat/useRemoteChatPersistence";
import { useChatStore } from "../store";
import { WorkspaceResources } from "../components/workspace/WorkspaceResources";
import { WorkspaceSearch } from "../components/workspace/WorkspaceSearch";
import { invalidateDocumentCatalog } from "../store/documents/documentCatalogStore";
import type { WorkspaceScope } from "../api/workspaceFetch";
import styles from "../styles/shared/Workspace.module.css";
import localStyles from "./WorkspaceLayout.module.css";

const modules = [
  { path: "/", label: "AI智能聊天", icon: localStyles.chatIcon },
  { path: "/documents", label: "文档资料", icon: localStyles.docsIcon },
  { path: "/notes", label: "笔记", icon: localStyles.notesIcon },
  { path: "/artifacts", label: "成果", icon: localStyles.artifactsIcon },
  { path: "/tasks", label: "任务清单", icon: localStyles.tasksIcon },
];

function viewportQuery(query: string) {
  const read = () => window.matchMedia(query).matches;
  const subscribe = (notify: () => void) => {
    const media = window.matchMedia(query);
    media.addEventListener("change", notify);
    return () => media.removeEventListener("change", notify);
  };
  return { read, subscribe };
}

const railViewport = viewportQuery("(min-width: 851px)");
const resourceViewport = viewportQuery("(min-width: 1120px)");

export interface WorkspaceOutletContext {
  scope: WorkspaceScope;
  workspaceName: string;
  historyHost: HTMLDivElement | null;
  refreshResources: () => void;
  homeInput: string;
  setHomeInput: Dispatch<SetStateAction<string>>;
  conversationPersistence: ReturnType<typeof useRemoteChatPersistence>;
}

export function WorkspaceLayout({ scope, workspaceName, workspaces, onSelectWorkspace, onOpenSettings, flushWritesRef }: {
  scope: WorkspaceScope;
  workspaceName: string;
  workspaces: { id: string; name: string }[];
  onSelectWorkspace: (id: string) => Promise<void>;
  onOpenSettings: () => void;
  flushWritesRef: RefObject<(() => Promise<void>) | null>;
}) {
  const conversationPersistence = useRemoteChatPersistence(invalidateDocumentCatalog, scope);
  const { flushWrites } = conversationPersistence;
  const { pathname } = useLocation();
  const isChat = Boolean(matchPath("/", pathname) || matchPath("/chat/*", pathname));
  const [homeInput, setHomeInput] = useState("");
  const [historyHost, setHistoryHost] = useState<HTMLDivElement | null>(null);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState("");
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const [resourceRevision, setResourceRevision] = useState(0);
  const resourceDialog = useRef<HTMLDialogElement>(null);
  const hasRail = useSyncExternalStore(railViewport.subscribe, railViewport.read);
  const wideResources = useSyncExternalStore(resourceViewport.subscribe, resourceViewport.read);
  const refreshResources = useCallback(() => setResourceRevision((revision) => revision + 1), []);

  useEffect(() => {
    const dialog = resourceDialog.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => { dialog.close(); };
  }, [resourcesOpen, wideResources, isChat]);

  async function switchTo(id: string) {
    if (switching || id === scope.id) return;
    setSwitching(true);
    setSwitchError("");
    try {
      await onSelectWorkspace(id);
    } catch (error) {
      setSwitchError(error instanceof Error ? error.message : "切换空间失败，请重试。");
    } finally {
      setSwitching(false);
    }
  }
  const theme = useChatStore((state) => state.theme);
  const setTheme = useChatStore((state) => state.setTheme);

  useEffect(() => {
    flushWritesRef.current = flushWrites;
    return () => { flushWritesRef.current = null; };
  }, [flushWrites, flushWritesRef]);

  useEffect(() => {
    document.body.dataset.theme = theme;
    const darkCss = document.getElementById("hljs-theme-dark") as HTMLLinkElement | null;
    const lightCss = document.getElementById("hljs-theme-light") as HTMLLinkElement | null;
    if (darkCss) darkCss.disabled = theme === "light";
    if (lightCss) lightCss.disabled = theme === "dark";
  }, [theme]);

  useEffect(() => {
    if (!isChat) window.scrollTo({ top: 0, behavior: "instant" });
  }, [isChat, pathname]);

  return (
    <div className={localStyles.workspace} data-chat={isChat} data-rail={hasRail} data-resources={isChat && wideResources}>
      <header className={localStyles.topbar}>
        <Link className={localStyles.identity} to="/">
          <span className={styles.brandMark} aria-hidden="true"><i /><i /><i /><i /></span>
          <strong>AI Workspace</strong>
        </Link>
        <WorkspaceSearch workspaceId={scope.id} />
        <button type="button" className={localStyles.workspaceSwitcher} onClick={onOpenSettings}
          aria-label={`管理工作空间，当前 ${workspaceName}`} aria-haspopup="dialog" title={workspaceName}>
          <span>{workspaceName}</span><span className="control-chevron" aria-hidden="true" />
        </button>
        {isChat && !wideResources && <button type="button" className={localStyles.resourceToggle}
          aria-label="查看空间概览" aria-haspopup="dialog" onClick={() => setResourcesOpen(true)}>概览</button>}
        <button
          type="button"
          className={localStyles.themeButton}
          aria-label="切换主题"
          title="切换主题"
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
        >
          <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
        </button>
      </header>
      <div className={localStyles.rail}>
        {hasRail && <nav className={localStyles.spaceList} aria-label="工作空间">
          <div className={localStyles.railHeading}>
            <h2>工作空间</h2>
            <button type="button" className={localStyles.railAdd} onClick={onOpenSettings} aria-label="管理工作空间">＋</button>
          </div>
          {workspaces.map(({ id, name }) => (
            <button key={id} type="button" disabled={switching} title={name}
              aria-current={scope.id === id ? "true" : undefined}
              aria-label={"切换到工作空间 " + name} onClick={() => void switchTo(id)}>
              <span className={localStyles.spaceMark} aria-hidden="true">{Array.from(name)[0]}</span>
              <span>{name}</span>
            </button>
          ))}
          {switchError && <p className={localStyles.switchError} role="alert">{switchError}</p>}
        </nav>}
        <nav className={localStyles.navigation} aria-label="工作台模块">
          {hasRail && <div className={localStyles.railHeading}><h2>空间功能</h2></div>}
        {modules.map(({ path, label, icon }) => {
          const active = path === "/" ? isChat : Boolean(matchPath(path, pathname));
          return (
            <Link key={path} to={path} className={active ? localStyles.activeNav : undefined}
              aria-current={active ? "page" : undefined}>
              <span className={`${localStyles.navIcon} ${icon}`} aria-hidden="true" />
              {label}
            </Link>
          );
        })}
        </nav>
        {isChat && hasRail && <div className={localStyles.historyHost} ref={setHistoryHost} />}
      </div>
      <div className={localStyles.content}><Outlet context={{
        scope, workspaceName, historyHost: hasRail ? historyHost : null, refreshResources,
        homeInput, setHomeInput, conversationPersistence,
      }} /></div>
      {isChat && (wideResources ? (
        <aside className={localStyles.resources} aria-label="空间概览">
          <WorkspaceResources scope={scope} revision={resourceRevision} />
        </aside>
      ) : resourcesOpen && (
        <dialog ref={resourceDialog} className={localStyles.resourceDialog} aria-labelledby="workspace-resources-title"
          onCancel={(event) => { event.preventDefault(); setResourcesOpen(false); }}>
          <div className={localStyles.resourceDialogHeader}>
            <h2 id="workspace-resources-title">空间概览</h2>
            <button type="button" className={styles.textButton} onClick={() => setResourcesOpen(false)}>关闭</button>
          </div>
          <WorkspaceResources scope={scope} revision={resourceRevision} onNavigate={() => setResourcesOpen(false)} />
        </dialog>
      ))}
    </div>
  );
}
