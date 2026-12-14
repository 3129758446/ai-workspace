import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

type SelectOption<Value extends string> = {
  value: Value;
  label: string;
  disabled?: boolean;
};

type SelectGroup<Value extends string> = {
  label?: string;
  options: readonly SelectOption<Value>[];
};

/** 分组选项的键盘焦点留在触发按钮，通过 aria-activedescendant 标记活动项。 */
export function ComposerSelect<Value extends string>({ label, value, groups, className, disabled, title, onFocus, onChange }: {
  label: string;
  value: Value;
  groups: readonly SelectGroup<Value>[];
  className: string;
  disabled?: boolean;
  title?: string;
  onFocus?: () => void;
  onChange: (value: Value) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const popupId = useId();
  const [active, setActive] = useState<Value | null>(null);
  const options = groups.flatMap((group) => group.options);
  const enabled = options.filter((item) => !item.disabled);
  const current = options.find((item) => item.value === value);
  const selected = enabled.find((item) => item.value === value);
  const open = !disabled && active !== null;
  const highlighted = enabled.find((item) => item.value === active) ?? selected ?? enabled[0];
  const activeId = highlighted ? popupId + "-" + options.indexOf(highlighted) : undefined;

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setActive(null);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  useEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeId]);

  function choose(option: SelectOption<Value>) {
    if (option.disabled) return;
    setActive(null);
    if (value !== option.value) onChange(option.value);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setActive(null);
      return;
    }
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      if (open && highlighted) choose(highlighted);
      else setActive((selected ?? enabled[0])?.value ?? null);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const position = highlighted ? enabled.indexOf(highlighted) : -1;
    const last = enabled.length - 1;
    let next = position;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    else if (!open) next = selected ? position : event.key === "ArrowUp" ? last : 0;
    else if (event.key === "ArrowUp") next = Math.max(0, position - 1);
    else next = Math.min(last, position + 1);
    setActive(enabled[next]?.value ?? null);
  }

  function renderOption(option: SelectOption<Value>) {
    const id = popupId + "-" + options.indexOf(option);
    return (
      <div id={id} key={option.value} role="option" aria-selected={option.value === value}
        aria-disabled={option.disabled || undefined} className="composer-menu-option"
        data-highlighted={option.value === highlighted?.value}
        onMouseDown={(event) => event.preventDefault()}
        onMouseMove={() => { if (!option.disabled) setActive(option.value); }}
        onClick={() => choose(option)}>
        {option.label}
        {option.value === value && <span className="composer-menu-check" aria-hidden="true">✓</span>}
      </div>
    );
  }

  return (
    <div ref={root} className="composer-select" data-open={open}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setActive(null); }}>
      <button type="button" className={className + " composer-select-trigger"} title={title ?? current?.label}
        role="combobox" aria-label={label} aria-expanded={open} aria-haspopup="listbox"
        aria-controls={open ? popupId : undefined} aria-activedescendant={open ? activeId : undefined}
        disabled={disabled} onFocus={onFocus} onKeyDown={onKeyDown}
        onClick={() => setActive(open ? null : (selected ?? enabled[0])?.value ?? null)}>
        <span>{current?.label ?? value}</span><span className="control-chevron" aria-hidden="true" />
      </button>
      {open && (
        <div role="listbox" id={popupId} aria-label={label} className="composer-menu">
          {groups.map((group) => group.label ? (
            <div role="group" aria-label={group.label} className="composer-menu-group" key={group.label}>
              <div className="composer-menu-heading" aria-hidden="true">{group.label}</div>
              {group.options.map(renderOption)}
            </div>
          ) : group.options.map(renderOption))}
        </div>
      )}
    </div>
  );
}
