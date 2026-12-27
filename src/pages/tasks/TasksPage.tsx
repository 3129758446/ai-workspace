import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { createTask, deleteTask, updateTask, type TaskPriority, type TaskStatus, type WorkspaceTask } from "../../api/tasks";
import { useTaskCatalog } from "../../hooks/tasks/useTaskCatalog";
import { TaskDeadlinePicker } from "../../components/tasks/TaskDeadlinePicker";
import { getWorkspaceScope, isCurrentWorkspace } from "../../api/workspaceFetch";
import styles from "../../styles/shared/Workspace.module.css";
import localStyles from "./TasksPage.module.css";

const statuses = { pending: "待办", in_progress: "进行中", completed: "已完成" } satisfies Record<TaskStatus, string>;
const priorities = { low: "低", normal: "普通", high: "高" } satisfies Record<TaskPriority, string>;
const filters = { all: "全部", ...statuses, overdue: "已逾期" };
type TaskFilter = keyof typeof filters;

const emptyForm = {
  title: "", description: "", dueAt: "", priority: "normal" as TaskPriority, status: "pending" as TaskStatus,
};
const formatter = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });

/** 将服务端的截止时间转换成选择器使用的本地日期与时间。 */
function dateInputValue(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return "不足 1 分钟";
  const minutes = Math.floor(seconds / 60);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  if (days > 0) return hours ? `${days} 天 ${hours} 小时` : `${days} 天`;
  const remainder = minutes % 60;
  if (hours > 0) return remainder ? `${hours} 小时 ${remainder} 分钟` : `${hours} 小时`;
  return `${minutes} 分钟`;
}

function deadlineLabel(task: WorkspaceTask): string {
  if (task.overdue) return task.overdueSeconds ? `已逾期 ${formatDuration(task.overdueSeconds)}` : "已逾期";
  return task.remainingSeconds === null ? "" : `剩余 ${formatDuration(task.remainingSeconds)}`;
}

export function TasksPage() {
  const { tasks, status, load } = useTaskCatalog(false);
  const [params, setParams] = useSearchParams();
  const selectedId = params.get("task");
  const selectedTask = tasks.find(({ id }) => selectedId === id);
  const selectedTaskRow = useRef<HTMLLIElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState(emptyForm);
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [editing, setEditing] = useState<WorkspaceTask | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void load(true);
    const refresh = () => {
      if (!document.hidden) void load(true);
    };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  useEffect(() => {
    if (!selectedTask?.id) return;
    const frame = requestAnimationFrame(() => selectedTaskRow.current?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [selectedTask?.id]);

  const pending = tasks.filter((task) => task.status === "pending").length;
  const inProgress = tasks.filter((task) => task.status === "in_progress").length;
  const completed = tasks.length - pending - inProgress;
  const overdue = tasks.filter((task) => task.overdue).length;
  const visible = tasks.filter((task) => task.id === selectedId ||
    filter === "all" || (filter === "overdue" ? task.overdue : task.status === filter));

  const resetForm = () => {
    setEditing(null);
    setForm(emptyForm);
  };

  async function applyChange(change: () => Promise<unknown>, after: () => void = () => {}) {
    const workspace = getWorkspaceScope();
    setBusy(true);
    setError(null);
    try {
      await change();
      if (!isCurrentWorkspace(workspace)) return;
      await load(true);
      after();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  // 截止时间未修改时沿用原时间戳，避免保存其他字段时丢掉原有的秒数。
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !form.title.trim()) return;
    const { title, description, priority } = form;
    const dueAt = editing && form.dueAt === dateInputValue(editing.dueAt) ? editing.dueAt
      : form.dueAt ? new Date(form.dueAt).toISOString() : null;
    const draft = { title, description, priority, dueAt };
    void applyChange(
      () => editing ? updateTask(editing.id, {
        ...(title !== editing.title && { title }),
        ...(description !== editing.description && { description }),
        ...(priority !== editing.priority && { priority }),
        ...(dueAt !== editing.dueAt && { dueAt }),
        ...(form.status !== editing.status && { status: form.status }),
      }) : createTask(draft),
      () => {
        resetForm();
        if (!editing) setFilter("all");
      },
    );
  }

  function edit(task: WorkspaceTask) {
    setError(null);
    setEditing(task);
    setForm({
      title: task.title, description: task.description, priority: task.priority,
      dueAt: dateInputValue(task.dueAt), status: task.status,
    });
    titleInput.current?.focus();
  }

  return (
    <main className={styles.page}>
      <div className={styles.pageHeading}>
        <div>
          <h1>任务清单</h1>
          <p className={localStyles.taskSummary}>
            <span>待办 <strong>{pending}</strong></span>
            <span>进行中 <strong>{inProgress}</strong></span>
            <span>已完成 <strong>{completed}</strong></span>
            <span className={overdue ? localStyles.taskOverdue : undefined}>逾期 <strong>{overdue}</strong></span>
          </p>
        </div>
      </div>
      <section className={styles.panel} aria-label="任务清单">
        <form className={localStyles.taskForm} onSubmit={submit}>
          <label className={localStyles.taskTitleField}>
            任务名称
            <input ref={titleInput} placeholder="输入任务名称" value={form.title}
              maxLength={160} onChange={(event) => setForm({ ...form, title: event.target.value })} required />
          </label>
          <TaskDeadlinePicker value={form.dueAt} onChange={(dueAt) => setForm({ ...form, dueAt })} />
          <label>
            优先级
            <select aria-label="优先级" value={form.priority} onChange={(event) => setForm({ ...form, priority: event.target.value as TaskPriority })}>
              {Object.entries(priorities).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {editing && <label>
            状态
            <select aria-label="状态" value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value as TaskStatus })}>
              {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>}
          <label className={localStyles.taskTitleField}>
            说明
            <textarea value={form.description} placeholder="选填" rows={2} maxLength={2000}
              onChange={(event) => setForm({ ...form, description: event.target.value })} />
          </label>
          <div className={localStyles.taskActions}>
            {editing && <button type="button" className={styles.textButton} onClick={resetForm} disabled={busy}>取消</button>}
            <button type="submit" className={styles.primaryButton} disabled={!form.title.trim() || busy}>
              {editing ? "保存修改" : "添加任务"}
            </button>
          </div>
        </form>
        {error && <p className={localStyles.taskNotice} role="alert">{error}</p>}
        <div className={localStyles.filters} aria-label="按状态筛选任务">
          {(Object.entries(filters) as [TaskFilter, string][]).map(([value, label]) => (
            <button type="button" key={value} aria-pressed={filter === value}
              onClick={() => {
                setFilter(value);
                if (selectedId) setParams({}, { replace: true });
              }}>{label}</button>
          ))}
        </div>
        {status === "idle" || status === "loading" ? <p className={styles.empty} role="status">正在加载任务…</p> :
          status === "error" ? <div className={styles.empty} role="status">
            任务列表读取失败。{" "}
            <button type="button" className={styles.textButton} onClick={() => void load(true)}>重试</button>
          </div> : visible.length ? (
          <ul className={localStyles.taskList}>
            {visible.map((task) => {
              const done = task.status === "completed";
              const deadline = deadlineLabel(task);
              return (
                <li key={task.id} data-selected={task.id === selectedId} ref={task.id === selectedId ? selectedTaskRow : undefined}>
                  <div className={localStyles.taskDetails}>
                    <label>
                      <input type="checkbox" checked={done} disabled={busy} onChange={() => void applyChange(
                        () => updateTask(task.id, { status: done ? "pending" : "completed" }),
                      )} />
                      <strong className={done ? localStyles.crossed : undefined}>{task.title}</strong>
                    </label>
                    {task.description && <p className={localStyles.taskDescription}>{task.description}</p>}
                    <div className={localStyles.taskMeta}>
                      <span className={localStyles.taskStatus} data-status={task.status}>{statuses[task.status]}</span>
                      <span className={task.priority === "high" ? localStyles.taskPriority : undefined}>{priorities[task.priority]}优先级</span>
                      <span>创建于 <time dateTime={task.createdAt}>{formatter.format(new Date(task.createdAt))}</time></span>
                      {task.completedAt && <span>完成于 <time dateTime={task.completedAt}>{formatter.format(new Date(task.completedAt))}</time></span>}
                    </div>
                  </div>
                  {task.dueAt && <div className={localStyles.taskDeadline}>
                    <time dateTime={task.dueAt}>截止 {formatter.format(new Date(task.dueAt))}</time>
                    {deadline && <strong className={task.overdue ? localStyles.taskOverdue : undefined}>{deadline}</strong>}
                  </div>}
                  <div className={localStyles.taskActions}>
                    <button type="button" className={styles.textButton} disabled={busy}
                      aria-label={`编辑任务 ${task.title}`} onClick={() => edit(task)}>编辑</button>
                    <button type="button" className={styles.textButton} disabled={busy} aria-label={`删除任务 ${task.title}`}
                      onClick={() => {
                        if (!window.confirm(`确定删除任务“${task.title}”？`)) return;
                        void applyChange(() => deleteTask(task.id), () => {
                          if (editing?.id === task.id) resetForm();
                        });
                      }}>删除</button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : <p className={styles.empty}>{tasks.length ? "没有符合筛选条件的任务" : "暂无任务，输入名称即可添加。"}</p>}
      </section>
    </main>
  );
}
