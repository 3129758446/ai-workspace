import { useRef } from "react";
import { minColumnWidth } from "./useWorkspaceColumn";
import styles from "./WorkspaceLayout.module.css";

export function WorkspaceColumnToggle({ label, controls, collapsed, onToggle, conversation = false }: {
  label: string;
  controls: string;
  collapsed: boolean;
  onToggle: () => void;
  conversation?: boolean;
}) {
  const action = `${collapsed ? "展开" : "折叠"}${label}`;
  return (
    <button type="button" className={styles.columnToggle} aria-label={action} title={action}
      aria-controls={controls} aria-expanded={!collapsed} onClick={onToggle}>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
        strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
        <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
        <path d={conversation ? "M6 4v12m5-12v12" : "M8 4v12"} />
      </svg>
    </button>
  );
}

export function WorkspaceColumnResizeHandle({ label, controls, edge, width, maxWidth, onResize }: {
  label: string;
  controls: string;
  edge: number;
  width: number;
  maxWidth: number;
  onResize: (width: number) => void;
}) {
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  function resize(requestedWidth: number) {
    const nextWidth = Math.max(minColumnWidth, Math.min(maxWidth, Math.round(requestedWidth)));
    if (nextWidth !== width) onResize(nextWidth);
  }

  return (
    <div className={styles.columnResizeHandle} style={{ left: edge }} role="separator" tabIndex={0}
      aria-label={`调整${label}宽度`} aria-controls={controls} aria-orientation="vertical"
      aria-valuemin={minColumnWidth} aria-valuemax={maxWidth} aria-valuenow={width}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
      }}
      onPointerMove={(event) => {
        const activeDrag = drag.current;
        if (activeDrag?.pointerId === event.pointerId) {
          resize(activeDrag.startWidth + event.clientX - activeDrag.startX);
        }
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 32 : 8;
        const keyWidths: Record<string, number | undefined> = {
          ArrowLeft: width - step, ArrowRight: width + step, Home: minColumnWidth, End: maxWidth,
        };
        const nextWidth = Object.hasOwn(keyWidths, event.key) ? keyWidths[event.key] : undefined;
        if (nextWidth === undefined) return;
        event.preventDefault();
        resize(nextWidth);
      }}
    />
  );
}
