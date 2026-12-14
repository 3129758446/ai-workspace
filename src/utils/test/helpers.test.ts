import { describe, it, expect } from "vitest";
import { uid } from "../helpers";

describe("helpers.ts 工具函数测试", () => {
  describe("uid", () => {
    it("应该生成带有指定前缀的 ID", () => {
      const id = uid("test");
      expect(id.startsWith("test-")).toBe(true);
    });

    it("多次调用生成的 ID 应该不同", () => {
      const id1 = uid();
      const id2 = uid();
      expect(id1).not.toBe(id2);
    });
  });
});
