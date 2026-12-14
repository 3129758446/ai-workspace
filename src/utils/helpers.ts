/**
 * 文件功能：通用工具函数集合，承载与业务弱相关但高复用的能力。
 * 设计思路：
 * 1. 将“纯函数/轻副作用函数”集中到工具层，避免在组件内重复实现。
 * 2. 工具函数保持单一职责，例如滚动控制和 ID 生成。
 * 3. 尽量保持输入输出可预期，便于后续单元测试与行为复用。
 */

// 延迟到下一帧滚动，避免与当前批次 DOM 更新抢时序导致滚动高度不准确。
export function scrollToBottom(behavior: ScrollBehavior = "smooth"): void {
  const scroll = () => {
    const targetTop = Math.max(
      document.body.scrollHeight,
      document.documentElement.scrollHeight,
    );
    window.scrollTo({ top: targetTop, behavior });
  };
  // 跟随流式消息时在当前布局帧滚动，避免总落后于新增的一行。
  if (behavior === "smooth") window.requestAnimationFrame(scroll);
  else scroll();
}

// 轻量唯一 ID，满足前端会话级唯一性即可。
export function uid(prefix = "id"): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** 浏览器禁用本地存储时，调用方继续使用默认偏好。 */
export function readBrowserPreference(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** 尽量保留下次打开所用的偏好；存储失败时，当前页面的内存状态仍有效。 */
export function writeBrowserPreference(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* 本地存储可能被浏览器限制。 */ }
}
