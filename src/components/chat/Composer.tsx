/**
 * 文件功能：底部输入区组件，承载输入、上传、发送、停止、模型切换和清空操作。
 * 设计思路：
 * 1. 组件只做视图与事件转发，不直接处理聊天业务，保持可复用与可测试。
 * 2. 输入发送能力由 canSend 派生计算，保证按钮状态与业务约束一致。
 * 3. 上传列表作为受控渲染，删除动作通过回调交给上层统一管理资源释放。
 */

import { useEffect, useState, type ChangeEvent, type KeyboardEvent, type Ref, type RefObject } from "react";
import { fetchChatModels, type AvailableChatModel } from "../../api/chat";
import { defaultTurnSelection } from "../../types/chat";
import type {
  ChatContextMode,
  ChatTurnSelection,
  ModelProviderMode,
  UploadingImage,
  UploadingTextFile,
} from "../../types/chat";
import { FileAttachmentCard } from "./FileAttachmentCard";
import { ComposerSelect } from "./ComposerSelect";
import { WorkspaceFilePicker } from "../documents/WorkspaceFilePicker";
import type { WorkspaceScope } from "../../api/workspaceFetch";
import { MAX_TEXT_FILE_COUNT } from "../../utils/fileUpload";

const FILE_STATUS_LABELS = {
  parsing: "解析中",
  ready: "已就绪",
  error: "解析失败",
};

interface ComposerProps {
  input: string;
  modelProvider: ModelProviderMode;
  isStreaming: boolean; // AI 是否正在打字
  uploadingImages: UploadingImage[]; // 待发送图片列表
  uploadingFiles: UploadingTextFile[]; // 待发送文本文件列表
  workspaceScope?: WorkspaceScope;
  turnSelection?: ChatTurnSelection;
  onContextModeChange?: (mode: ChatContextMode) => void;
  onToggleWorkspaceFile?: (file: ChatTurnSelection["files"][number]) => void;
  onToggleWorkspaceNote?: (note: ChatTurnSelection["notes"][number]) => void;
  messageInputRef: RefObject<HTMLTextAreaElement | null>; // 输入框 DOM 引用
  composerRef?: Ref<HTMLElement>;
  fileInputRef: RefObject<HTMLInputElement | null>; // 文件上传 DOM 引用
  onInputChange: (value: string) => void; // 输入框文字变化
  onSend: () => void; // 发送消息
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void; // 输入框按键事件
  onUploadClick: () => void; // 点击上传按钮，触发文件选择
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void; // 文件选择后事件
  onRemoveImage: (id: string) => void; // 移除待发送图片
  onRemoveFile: (id: string) => void; // 移除待发送文本文件
  onStop: () => void; // 停止 AI 打字
  onModelProviderChange: (provider: ModelProviderMode) => void; // 切换当前型号
  onClearConversation: () => void; // 清空对话
}

export function Composer({
  input,
  modelProvider,
  isStreaming,
  uploadingImages,
  uploadingFiles,
  workspaceScope,
  turnSelection = defaultTurnSelection,
  onContextModeChange,
  onToggleWorkspaceFile,
  onToggleWorkspaceNote,
  messageInputRef,
  composerRef,
  fileInputRef,
  onInputChange,
  onSend,
  onKeyDown,
  onUploadClick,
  onFileChange,
  onRemoveImage,
  onRemoveFile,
  onStop,
  onModelProviderChange,
  onClearConversation,
}: ComposerProps) {
  const { mode: contextMode, files: selectedWorkspaceFiles, notes: selectedNotes } = turnSelection;
  const hasReadyFile = uploadingFiles.some((file) => file.status === "ready");
  const hasSelectedContext = contextMode !== "off" &&
    (hasReadyFile || selectedWorkspaceFiles.length > 0 || selectedNotes.length > 0);
  const needsSelection = contextMode === "selected" && !hasSelectedContext;
  const canSend = !isStreaming && !needsSelection &&
    (input.trim().length > 0 || uploadingImages.length > 0 || hasSelectedContext);
  const [models, setModels] = useState<AvailableChatModel[]>([]);
  const selectedModel = models.find(({ id }) => id === modelProvider);
  useEffect(() => {
    const textarea = messageInputRef.current;
    if (!textarea) return;

    function fitInput(element: HTMLTextAreaElement) {
      element.style.overflowY = "hidden";
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight}px`;
      element.style.overflowY = element.scrollHeight > element.clientHeight ? "auto" : "hidden";
    }

    fitInput(textarea);
    let lastWidth = textarea.offsetWidth;
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
      const width = textarea.offsetWidth;
      if (width === lastWidth) return;
      lastWidth = width;
      fitInput(textarea);
    });
    observer?.observe(textarea);
    const fitOnResize = () => fitInput(textarea);
    window.addEventListener("resize", fitOnResize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fitOnResize);
    };
  }, [input, messageInputRef]);

  useEffect(() => {
    let current = true;
    void fetchChatModels().then(({ items }) => {
      if (current) setModels(items);
    }).catch(() => {});
    return () => { current = false; };
  }, []);
  const groupLabels = [...new Set(models.map(({ group }) => group))];
  const modelOptions = [
    { options: [
      { value: "auto", label: "自动" },
      ...(modelProvider !== "auto" && !selectedModel
        ? [{ value: modelProvider, label: modelProvider + "（不可用）", disabled: true }] : []),
    ] },
    ...groupLabels.map((label) => ({
      label, options: models.filter(({ group }) => group === label).map(({ id, label }) => ({ value: id, label })),
    })),
  ];

  return (
    <footer className="composer-wrap" ref={composerRef}>
      {/* 上传预览区：展示发送前临时图片，并支持移除 */}
      <section className="upload-preview">
        {uploadingImages.map((item) => (
          <article key={item.id} className="preview-item">
            <img src={item.url} alt="上传图片预览" />
            <button
              className="remove-preview"
              type="button"
              title="移除"
              onClick={() => onRemoveImage(item.id)}
            >
              ×
            </button>
          </article>
        ))}
        {uploadingFiles.map((item) => (
          <FileAttachmentCard
            key={item.id}
            file={item}
            status={item.status === "ready" && contextMode === "off" ? "仅保存到空间" : FILE_STATUS_LABELS[item.status]}
            error={item.error}
            onRemove={() => onRemoveFile(item.id)}
          />
        ))}
        {selectedWorkspaceFiles.map((item) => (
          <FileAttachmentCard key={item.id} file={item} status="空间资料"
            onRemove={onToggleWorkspaceFile && (() => onToggleWorkspaceFile(item))} />
        ))}
        {selectedNotes.map((note) => (
          <button type="button" key={note.id} className="composer-note-chip"
            aria-label={`移除笔记 ${note.title}`} onClick={() => onToggleWorkspaceNote?.(note)}>
            笔记 · {note.title} <span aria-hidden="true">×</span>
          </button>
        ))}
      </section>

      <div className="composer-row">
        <div className="composer">
          {/* 输入框 */}
          <textarea
            ref={messageInputRef}
            id="messageInput"
            value={input}
            placeholder="有什么问题尽管问我"
            rows={1}
            onChange={(event) => onInputChange(event.target.value)}
            onKeyDown={onKeyDown}
          />

          <div className="composer-actions">
            <div className="model-select-wrap" title={selectedModel?.label ?? "选择使用的模型"}>
              <ComposerSelect label="选择使用的模型" className="model-select" value={modelProvider}
                groups={modelOptions} disabled={isStreaming} onChange={onModelProviderChange}
                onFocus={() => { void fetchChatModels().then(({ items }) => setModels(items)).catch(() => {}); }} />
            </div>
            {/* 文件输入框保持隐藏，通过按钮触发点击 */}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,.txt,.md,.markdown,.json,.csv,.log,.js,.ts,.tsx,.jsx,.css,.html,.xml,.yaml,.yml,text/*,application/json"
              multiple
              hidden
              onChange={onFileChange}
            />
            <button
              className="circle-btn"
              type="button"
              title="上传图片或文本文件"
              aria-label="上传图片或文本文件"
              onClick={onUploadClick}
            >
              +
            </button>
            {onContextModeChange && <div className="composer-context">
              <ComposerSelect<ChatContextMode> label="本轮资料模式" className="composer-context-select"
                value={contextMode} disabled={isStreaming} onChange={onContextModeChange}
                title={hasReadyFile && contextMode === "auto" ? "本轮有新上传的文件，将仅查询所选资料" : undefined}
                groups={[{ options: [
                  { value: "auto", label: "自动检索" },
                  { value: "selected", label: "指定资料" },
                  { value: "off", label: "关闭引用" },
                ] }]} />
              {workspaceScope && onToggleWorkspaceFile && onToggleWorkspaceNote && <WorkspaceFilePicker
                scope={workspaceScope}
                selectedFiles={selectedWorkspaceFiles}
                selectedNotes={selectedNotes}
                limit={MAX_TEXT_FILE_COUNT - uploadingFiles.filter(({ status }) => status !== "error").length}
                disabled={isStreaming || contextMode === "off"}
                onSelectFile={onToggleWorkspaceFile}
                onSelectNote={onToggleWorkspaceNote} />}
            </div>}
            <button
              id="sendBtn"
              className={`circle-btn ${canSend ? "active" : ""}`}
              type="button"
              title={needsSelection ? "请选择本轮使用的文件或笔记" : "发送"}
              aria-label="发送"
              onClick={onSend}
              disabled={!canSend}
            >
              <span className="btn-glyph send-glyph">↑</span>
            </button>
            <button
              id="stopBtn"
              className={`circle-btn stop ${isStreaming ? "active" : ""}`}
              type="button"
              title="停止生成"
              aria-label="停止生成"
              onClick={onStop}
            >
              <span className="btn-glyph stop-glyph">■</span>
            </button>
          </div>
        </div>

        {/* 外部操作按钮 */}
        <div className="outer-actions">
          <button
            className="circle-btn"
            type="button"
            title="清空当前会话"
            aria-label="清空当前会话"
            onClick={onClearConversation}
          >
            ⌫
          </button>
        </div>
      </div>

    </footer>
  );
}
