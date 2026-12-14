import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useChatStore } from "../../store";
import { documentHref } from "../../utils/documentHref";
import { useDocumentCatalog } from "../../hooks/documents/useDocumentCatalog";
import { useTaskCatalog } from "../../hooks/tasks/useTaskCatalog";
import localStyles from "./WorkspaceSearch.module.css";

export function WorkspaceSearch({ workspaceId }: { workspaceId: string }) {
  const input = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(false);
  const conversationList = useChatStore((state) => state.conversationList);
  const term = query.trim().toLowerCase();
  const open = active && Boolean(term);
  const { files, status: documentStatus } = useDocumentCatalog(open);
  const { tasks, status: taskStatus } = useTaskCatalog(open);

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);

  const matches = (value: string) => value.toLowerCase().includes(term);
  const results = term ? [
    ...conversationList.filter(({ title }) => matches(title)).slice(0, 4).map(({ id, title }) => ({
      title, kind: "会话", to: `/chat/${encodeURIComponent(id)}`,
    })),
    ...files.filter(({ name }) => matches(name)).slice(0, 4).map((file) => ({
      title: file.name, kind: "文档", to: documentHref(file.id, workspaceId),
    })),
    ...tasks.filter(({ title }) => matches(title)).slice(0, 4).map(({ id, title }) => ({
      title, kind: "任务", to: `/tasks?${new URLSearchParams({ task: id })}`,
    })),
  ] : [];
  const close = () => {
    setQuery("");
    setActive(false);
    input.current?.blur();
  };

  return (
    <div
      className={localStyles.search}
      role="search"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setActive(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") close();
      }}
    >
      <span className={localStyles.searchIcon} aria-hidden="true" />
      <input
        ref={input}
        type="search"
        aria-label="搜索工作台"
        placeholder="搜索会话、文档或任务"
        value={query}
        onFocus={() => setActive(true)}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && open && results[0]) {
            navigate(results[0].to);
            close();
          }
        }}
      />
      <kbd className={localStyles.shortcut}>Ctrl K</kbd>
      {open && (
        <div className={localStyles.searchResults}>
          {results.length ? results.map(({ title, kind, to }) => (
            <Link key={to} to={to} onClick={close}>
              <span>{title}</span><small>{kind}</small>
            </Link>
          )) : <p role="status">
            {documentStatus === "loading" || documentStatus === "idle" || taskStatus === "loading" || taskStatus === "idle"
              ? "正在搜索…" : documentStatus === "error" || taskStatus === "error"
                ? "部分搜索结果无法读取" : "没有匹配的会话、文档或任务"}
          </p>}
        </div>
      )}
    </div>
  );
}
