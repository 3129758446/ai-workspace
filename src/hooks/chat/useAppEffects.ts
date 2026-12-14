/**
 * 文件功能：集中管理输入框高度和页面状态。
 * 设计思路：
 * 1. 将“和渲染无关但必须发生”的 effect 从 App.tsx 拆出，降低主组件复杂度。
 * 2. 以参数形式注入依赖状态，hook 保持纯编排，不持有额外业务状态。
 */

import { useEffect } from "react";
import type { RefObject } from "react";

interface UseAppEffectsParams {
  mode: "home" | "chat";
  messagesCount: number;
  input: string;
  messageInputRef: RefObject<HTMLTextAreaElement | null>;
}

export function useAppEffects({
  mode,
  messagesCount,
  input,
  messageInputRef,
}: UseAppEffectsParams) {
  // 切换到其他工作台模块时清理聊天激活态。
  useEffect(() => {
    document.body.classList.toggle(
      "chat-active",
      mode === "chat" && messagesCount > 0,
    );
    return () => document.body.classList.remove("chat-active");
  }, [mode, messagesCount]);

  useEffect(() => {
    if (mode !== "home") {
      return;
    }

    // 从聊天页回到首页或刷新首页时，避免复用上一页的底部滚动位置。
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [mode]);

  // 输入框自适应：先重置再按 scrollHeight 回填，避免删除内容后高度无法回缩。
  useEffect(() => {
    const inputEl = messageInputRef.current;
    if (!inputEl) {
      return;
    }

    function fitInput(element: HTMLTextAreaElement) {
      element.style.overflowY = "hidden";
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight}px`;
      // 高度交由 CSS 在不同视口限制，以实际可见高度决定是否允许滚动。
      element.style.overflowY = element.scrollHeight > element.clientHeight ? "auto" : "hidden";
    }

    fitInput(inputEl);
    const fitOnResize = () => fitInput(inputEl);
    window.addEventListener("resize", fitOnResize);
    return () => window.removeEventListener("resize", fitOnResize);
  }, [input, messageInputRef]);
}
