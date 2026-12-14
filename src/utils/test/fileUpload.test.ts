import { describe, it, expect, vi } from "vitest";
import {
  formatFileSize,
  getFileExtension,
  createUploadingTextFile,
  isSupportedTextFile,
  validateTextFile,
  MAX_TEXT_FILE_SIZE,
} from "../fileUpload";
describe("fileUpload.ts 工具函数测试", () => {
  it("在不提供 randomUUID 的 HTTP 页面仍可创建文本附件", () => {
    vi.stubGlobal("crypto", {});
    try {
      const file = new File(["会议纪要"], "notes.md", { type: "text/markdown" });
      const first = createUploadingTextFile(file);
      const second = createUploadingTextFile(file);
      expect(first).toMatchObject({ name: "notes.md", status: "parsing" });
      expect(first.id).toBeTruthy();
      expect(first.id).not.toBe(second.id);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe("formatFileSize", () => {
    it("应该正确格式化 B/KB/MB", () => {
      expect(formatFileSize(500)).toBe("500 B");
      expect(formatFileSize(1024)).toBe("1.0 KB");
      expect(formatFileSize(1024 * 1024)).toBe("1.0 MB");
    });
  });

  describe("getFileExtension", () => {
    it("应该提取正确的小写后缀", () => {
      expect(getFileExtension("test.TXT")).toBe("txt");
      expect(getFileExtension("no-extension")).toBe("");
      expect(getFileExtension(".gitignore")).toBe("gitignore");
    });
  });

  describe("isSupportedTextFile", () => {
    it("应该支持常见的代码和文本后缀", () => {
      const file = (name: string, type: string) => ({ name, type }) as File;
      expect(isSupportedTextFile(file("a.ts", "text/typescript"))).toBe(true);
      expect(isSupportedTextFile(file("a.json", "application/json"))).toBe(
        true,
      );
      expect(
        isSupportedTextFile(file("a.exe", "application/octet-stream")),
      ).toBe(false);
    });
  });

  describe("validateTextFile", () => {
    it("文件过大时应返回错误文案", () => {
      const largeFile = {
        size: MAX_TEXT_FILE_SIZE + 1,
        name: "big.txt",
        type: "text/plain",
      } as File;
      expect(validateTextFile(largeFile)).toContain("文件过大");
    });

    it("不支持的类型应返回错误文案", () => {
      const exeFile = {
        size: 100,
        name: "virus.exe",
        type: "application/x-msdownload",
      } as File;
      expect(validateTextFile(exeFile)).toContain("不支持该文件类型");
    });
  });
});
