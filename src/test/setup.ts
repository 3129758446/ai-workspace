import "@testing-library/jest-dom";
import { vi } from "vitest";

if (typeof window !== "undefined") {
  // 前端测试运行在 jsdom，后端测试运行在 node；只在有 window 时安装浏览器 mock。
  window.scrollTo = vi.fn();

  window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
    return window.setTimeout(() => cb(Date.now()), 0);
  });
}
