import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, Dispatch, RefObject, SetStateAction } from "react";
import { Link, matchPath, Outlet, useLocation } from "react-router-dom";
import { useRemoteChatPersistence } from "../hooks/chat/useRemoteChatPersistence";
import { useChatStore } from "../store";
import { WorkspaceResources } from "../components/workspace/WorkspaceResources";
import { WorkspaceSearch } from "../components/workspace/WorkspaceSearch";
import { WorkspaceColumnResizeHandle, WorkspaceColumnToggle } from "./WorkspaceColumnControls";
import { maxColumnWidth, useWorkspaceColumn } from "./useWorkspaceColumn";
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

function subscribeViewport(notify: () => void) {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
}

const readViewportWidth = () => window.innerWidth;
const railId = "workspace-navigation-column";
const historyId = "workspace-conversation-column";
const compactRailWidth = 56;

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
  const viewportWidth = useSyncExternalStore(subscribeViewport, readViewportWidth);
  const hasRail = viewportWidth >= 851;
  const wideResources = viewportWidth >= 1240;
  const navigation = useWorkspaceColumn("navigation");
  const history = useWorkspaceColumn("conversations");
  const showHistoryColumn = hasRail && isChat;
  const navigationOpen = hasRail && !navigation.collapsed;
  const historyOpen = showHistoryColumn && !history.collapsed;
  const railCollapsed = hasRail && navigation.collapsed;
  const resourceWidth = isChat && wideResources ? Math.min(318, Math.round(viewportWidth * .22)) : 0;
  // Reserve space for the main content when both columns are expanded.
  const columnLimit = Math.min(maxColumnWidth, Math.floor(
    (viewportWidth - resourceWidth - 440 - (railCollapsed ? compactRailWidth : 0)) /
    (navigationOpen && historyOpen ? 2 : 1),
  ));
  const defaultRailWidth = viewportWidth <= 1020 ? 198 : 224;
  const defaultHistoryWidth = Math.max(196, Math.min(256, Math.round(viewportWidth * .18)));
  const railWidth = navigationOpen ? Math.min(columnLimit, navigation.width ?? defaultRailWidth) :
    railCollapsed ? compactRailWidth : 0;
  const historyWidth = historyOpen ? Math.min(columnLimit, history.width ?? defaultHistoryWidth) : 0;
  const columnStyles = hasRail ? {
    "--workspace-rail-width": `${railWidth}px`,
    "--chat-sidebar-width": `${historyWidth}px`,
    "--workspace-resource-width": `${resourceWidth}px`,
  } as CSSProperties : undefined;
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
    <div className={localStyles.workspace} style={columnStyles} data-chat={isChat} data-rail={hasRail}>
      <header className={localStyles.topbar}>
        <Link className={localStyles.identity} to="/">
          <span className={styles.brandMark} aria-hidden="true"><i /><i /><i /><i /></span>
          <strong>AI Workspace</strong>
        </Link>
        {hasRail && <div className={localStyles.columnToggles}>
          <WorkspaceColumnToggle label="工作空间列" controls={railId} collapsed={navigation.collapsed} onToggle={navigation.toggle} />
          {showHistoryColumn && <WorkspaceColumnToggle label="会话列" controls={historyId} collapsed={history.collapsed}
            onToggle={history.toggle} conversation />}
        </div>}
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
      <div id={railId} className={localStyles.rail} data-collapsed={railCollapsed}>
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
              <span className={localStyles.spaceName}>{name}</span>
            </button>
          ))}
          {switchError && <p className={localStyles.switchError} role="alert">{switchError}</p>}
        </nav>}
        <nav className={localStyles.navigation} aria-label="工作台模块">
          {hasRail && !railCollapsed && <div className={localStyles.railHeading}><h2>空间功能</h2></div>}
        {modules.map(({ path, label, icon }) => {
          const active = path === "/" ? isChat : Boolean(matchPath(path, pathname));
          return (
            <Link key={path} to={path} className={active ? localStyles.activeNav : undefined}
              aria-label={label} title={railCollapsed ? label : undefined} aria-current={active ? "page" : undefined}>
              <span className={`${localStyles.navIcon} ${icon}`} aria-hidden="true" />
              <span className={localStyles.navLabel}>{label}</span>
            </Link>
          );
        })}
        </nav>
      </div>
      {showHistoryColumn && <div id={historyId} className={localStyles.historyHost} data-collapsed={history.collapsed} ref={setHistoryHost} />}
      {navigationOpen && <WorkspaceColumnResizeHandle label="工作空间列" controls={railId} edge={railWidth}
        width={railWidth} maxWidth={columnLimit} onResize={navigation.resize} />}
      {historyOpen && <WorkspaceColumnResizeHandle label="会话列" controls={historyId} edge={railWidth + historyWidth}
        width={historyWidth} maxWidth={columnLimit} onResize={history.resize} />}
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
