/**
 * 文件功能：集中维护界面偏好和快捷问题。
 * 设计思路：
 * 1. 所有“跨模块共享且相对稳定”的值统一放在常量文件，减少魔法字符串散落。
 * 3. 本地存储键统一命名，便于后续做设置面板或数据迁移。
 * 4. UI 预置文案集中管理，保证组件层只负责展示和交互。
 */

export const THEME_STORAGE = "LINGXI_THEME";
export const MODEL_PROVIDER_STORAGE = "LINGXI_MODEL_PROVIDER";

export const QUICK_PROMPTS = [
  "用一页汇报本周的项目进度",
  "把资料整理成一页摘要",
  "从会议记录中提取行动项",
  "制定下一阶段的工作计划",
] as const;

export const contentKinds = {
  note: { label: "笔记", path: "/notes" },
  artifact: { label: "成果", path: "/artifacts" },
} as const;

export const CONTENT_TITLE_LIMIT = 200;
