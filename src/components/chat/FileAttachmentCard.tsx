import type { MessageAttachment } from "../../types/chat";
import { formatFileSize } from "../../utils/fileUpload";

interface FileAttachmentCardProps {
  file: MessageAttachment;
  status?: string;
  error?: string;
  onRemove?: () => void;
}

export function FileAttachmentCard({ file, status, error, onRemove }: FileAttachmentCardProps) {
  return (
    <article className={`preview-file${error ? " error" : ""}`}>
      <div className="preview-file-main">
        <span className="preview-file-icon" aria-hidden="true">TXT</span>
        <div className="preview-file-copy">
          <strong title={file.name}>{file.name}</strong>
          <span>{formatFileSize(file.size)}{status && ` · ${status}`}</span>
          {error && <em>{error}</em>}
        </div>
      </div>
      {onRemove && (
        <button
          className="remove-preview"
          type="button"
          title="移除"
          aria-label={`移除 ${file.name}`}
          onClick={onRemove}
        >
          ×
        </button>
      )}
    </article>
  );
}
