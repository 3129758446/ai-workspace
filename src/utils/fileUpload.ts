/** 文件类型校验、大小显示与上传前的文本读取。 */
import type { UploadingTextFile } from "../types/chat";
import { uid } from "./helpers";

export const MAX_TEXT_FILE_SIZE = 1024 * 1024;
export const MAX_TEXT_FILE_COUNT = 3;

const SUPPORTED_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "csv",
  "log",
  "js",
  "ts",
  "tsx",
  "jsx",
  "css",
  "html",
  "xml",
  "yaml",
  "yml",
]);

const SUPPORTED_MIME_PREFIXES = ["text/"];
const SUPPORTED_MIME_TYPES = new Set([
  "application/json",
  "application/xml",
  "application/x-yaml",
  "application/yaml",
  "application/javascript",
  "application/typescript",
  "application/vnd.ms-excel",
]);

export function formatFileSize(size: number): string {
  if (size < 1024) { // 1KB 以下的文本直接返回。
    return `${size} B`;
  }

  if (size < 1024 * 1024) { // 1MB 以下的文本直接返回。
    return `${(size / 1024).toFixed(1)} KB`;
  }

  return `${(size / 1024 / 1024).toFixed(1)} MB`; // 其他情况返回 MB，保留一位小数。
}

// 从文件名中提取扩展名，统一小写处理。
export function getFileExtension(fileName: string): string {
  const segments = fileName.toLowerCase().split(".");
  return segments.length > 1 ? segments[segments.length - 1] : "";
}

// 检查文件是否为图片类型，支持常见的 image/* MIME 类型。
export function isImageFile(file: File): boolean {
  return file.type.startsWith("image/");
}

// 检查文件是否为支持的文本文件类型。
export function isSupportedTextFile(file: File): boolean {
  const extension = getFileExtension(file.name);
  const mime = file.type.toLowerCase();
  return (
    SUPPORTED_EXTENSIONS.has(extension) ||
    SUPPORTED_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix)) ||
    SUPPORTED_MIME_TYPES.has(mime)
  );
}

// 创建一个上传中的文本文件对象。
export function createUploadingTextFile(
  file: File,
  status: UploadingTextFile["status"] = "parsing",
  error?: string,
): UploadingTextFile {
  return {
    // 普通 HTTP 可能不提供 randomUUID，附件 ID 仍可用现有的本地生成器。
    id: globalThis.crypto?.randomUUID?.() ?? uid("file"),
    file,
    name: file.name || "未命名文件",
    size: file.size,
    type: file.type || "unknown",
    extension: getFileExtension(file.name),
    status,
    text: "",
    error,
    createdAt: Date.now(),
  };
}

// 验证文本文件是否符合要求。
export function validateTextFile(file: File): string | null {
  if (!isSupportedTextFile(file)) {
    return "不支持该文件类型，仅支持 txt、md、json、csv、log 和常见代码文本文件。";
  }

  if (file.size > MAX_TEXT_FILE_SIZE) {
    return `文件过大，单个文本文件不能超过 ${formatFileSize(MAX_TEXT_FILE_SIZE)}。`;
  }

  return null;
}

// 解析文本文件内容，返回文本字符串。
export async function parseTextFile(file: File): Promise<string> {
  if (typeof file.text !== "function") {
    throw new Error("当前浏览器不支持读取该文件，请更换浏览器后重试。");
  }

  const text = await file.text();
  if (!text.trim()) {
    throw new Error("文件内容为空，请选择包含文本内容的文件。");
  }

  return text;
}
