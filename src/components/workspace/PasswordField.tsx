import { useId, type ComponentPropsWithoutRef } from "react";
import styles from "../../styles/shared/Workspace.module.css";

type PasswordFieldProps = Omit<ComponentPropsWithoutRef<"input">, "id" | "type"> & {
  label: string;
  visible: boolean;
  onToggle: () => void;
};

export function PasswordField({ label, visible, onToggle, ...inputProps }: PasswordFieldProps) {
  const id = useId();
  const toggleLabel = `${visible ? "隐藏" : "显示"}${label}`;

  return (
    <div className={styles.accountPasswordField}>
      <label htmlFor={id}>{label}</label>
      <div className={styles.accountPasswordControl}>
        <input {...inputProps} id={id} type={visible ? "text" : "password"} />
        <button type="button" className={`${styles.textButton} ${styles.accountPasswordToggle}`}
          aria-label={toggleLabel} aria-controls={id} title={toggleLabel} disabled={inputProps.disabled} onClick={onToggle}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z" />
            <circle cx="12" cy="12" r="3" />
            {visible && <path d="m3 3 18 18" />}
          </svg>
        </button>
      </div>
    </div>
  );
}
