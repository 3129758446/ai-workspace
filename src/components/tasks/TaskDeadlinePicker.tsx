import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import styles from "./TaskDeadlinePicker.module.css";

const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const dayFormatter = new Intl.DateTimeFormat("zh-CN", { dateStyle: "long" });
const formatNumber = (value: number) => String(value).padStart(2, "0");
const hours = Array.from({ length: 24 }, (_, value) => formatNumber(value));
const minutes = Array.from({ length: 60 }, (_, value) => formatNumber(value));

function dateKey(date: Date) {
  return `${String(date.getFullYear()).padStart(4, "0")}-${formatNumber(date.getMonth() + 1)}-${formatNumber(date.getDate())}`;
}

function onDay(date: Date, day: number) {
  const next = new Date(date);
  next.setDate(day);
  return next;
}

function inMonth(date: Date, offset: number) {
  const next = onDay(date, 1);
  next.setMonth(next.getMonth() + offset);
  return next;
}

/** 弹窗内暂存日期与时间，用户确认或清除时才提交到外部表单。 */
export function TaskDeadlinePicker({ value, onChange }: {
  value: string;
  onChange: (value: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const focusDay = useRef(false);
  const [active, setActive] = useState(() => new Date());
  const [selected, setSelected] = useState("");
  const [hour, setHour] = useState("18");
  const [minute, setMinute] = useState("00");

  useLayoutEffect(() => {
    if (focusDay.current) {
      dialog.current?.querySelector<HTMLButtonElement>("[data-active-day]")?.focus();
      focusDay.current = false;
    }
  }, [active]);

  function open() {
    const [date = "", time = "18:00"] = value.split("T");
    const [initialHour, initialMinute] = time.split(":");
    // 日历提交当前月份后再聚焦活动日期，打开弹窗即可用方向键选择。
    focusDay.current = true;
    setActive(date ? new Date(`${date}T12:00`) : new Date());
    setSelected(date);
    setHour(initialHour);
    setMinute(initialMinute);
    dialog.current?.showModal();
  }

  // 方向键可跨月移动，日历更新后再聚焦目标日期按钮。
  function moveDay(event: KeyboardEvent<HTMLButtonElement>) {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    const nextDay = onDay(active, active.getDate() + offset);
    if (nextDay.getFullYear() < 1 || nextDay.getFullYear() > 9999) return;
    focusDay.current = true;
    setActive(nextDay);
  }

  function selectDate(date: Date) {
    setActive(date);
    setSelected(dateKey(date));
  }

  function commit(next: string) {
    onChange(next);
    dialog.current?.close();
  }

  const today = dateKey(new Date());
  const year = active.getFullYear();
  const month = active.getMonth() + 1;
  const firstDay = onDay(active, 1);
  const lastDay = onDay(inMonth(active, 1), 0);
  const leadingCells = (firstDay.getDay() + 6) % 7;

  return (
    <div className={styles.field}>
      <span className={styles.fieldLabel}>截止时间</span>
      <button type="button" className={styles.trigger} data-filled={Boolean(value)} aria-haspopup="dialog"
        aria-label={value ? `截止时间 ${value.replace("T", " ")}` : "选择截止时间"} onClick={open}>
        <span className={styles.icon} aria-hidden="true" />
        <span>{value ? value.replace("T", "  ") : "选择日期与时间"}</span>
      </button>
      <dialog ref={dialog} className={styles.dialog} aria-label="选择截止时间">
        <div className={styles.header}>
          <h2>截止时间</h2>
          <button type="button" className={styles.iconButton} aria-label="关闭日期选择" onClick={() => dialog.current?.close()}>×</button>
        </div>
        <div className={styles.month}>
          <button type="button" className={styles.iconButton} aria-label="上个月" disabled={year === 1 && month === 1}
            onClick={() => setActive(inMonth(active, -1))}>‹</button>
          <strong aria-live="polite">{year} 年 {month} 月</strong>
          <button type="button" className={styles.iconButton} aria-label="下个月" disabled={year === 9999 && month === 12}
            onClick={() => setActive(inMonth(active, 1))}>›</button>
        </div>
        <div className={styles.calendar} aria-label="日历">
          {weekdays.map((weekday) => <span className={styles.weekday} key={weekday}>{weekday}</span>)}
          {Array.from({ length: leadingCells }, (_, index) => <span key={`blank-${index}`} aria-hidden="true" />)}
          {Array.from({ length: lastDay.getDate() }, (_, index) => {
            const date = onDay(active, index + 1);
            const key = dateKey(date);
            const current = date.getDate() === active.getDate();
            return (
              <button type="button" className={styles.day} key={key} tabIndex={current ? 0 : -1}
                data-active-day={current ? "" : undefined} aria-label={dayFormatter.format(date)}
                aria-current={key === today ? "date" : undefined} aria-pressed={key === selected}
                onKeyDown={moveDay} onClick={() => selectDate(date)}>{date.getDate()}</button>
            );
          })}
        </div>
        <div className={styles.timeRow}>
          <button type="button" className={styles.plainButton} onClick={() => selectDate(new Date())}>今天</button>
          <div className={styles.time}>
            <select aria-label="小时" value={hour} onChange={(event) => setHour(event.target.value)}>
              {hours.map((time) => <option key={time}>{time}</option>)}
            </select>
            <span aria-hidden="true">:</span>
            <select aria-label="分钟" value={minute} onChange={(event) => setMinute(event.target.value)}>
              {minutes.map((time) => <option key={time}>{time}</option>)}
            </select>
          </div>
        </div>
        <div className={styles.footer}>
          <button type="button" className={styles.plainButton} disabled={!value} onClick={() => commit("")}>清除日期</button>
          <button type="button" className={styles.confirm} disabled={!selected} onClick={() => commit(`${selected}T${hour}:${minute}`)}>
            确定
          </button>
        </div>
      </dialog>
    </div>
  );
}
