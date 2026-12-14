/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from "vitest";
import {
  normalizeModelProvider,
  normalizeTheme,
  previewFromContent,
  shorten,
  createConversationRecord,
  deriveConversationPatch,
  sortConversationList,
} from "../chatStore.helpers";
import type { ApiMessage, Conversation, ConversationListItem } from "../../../types/chat";

/**
 * 测试文件：chatStore.helpers.test.ts
 * 目标：验证 Store 辅助逻辑的正确性。
 * 大厂价值点：Store 辅助函数决定了 UI 的状态展示（如标题生成），测试这些逻辑能保证用户体验的一致性。
 */

describe("chatStore.helpers.ts 辅助逻辑测试", () => {
  it("保留具体型号并将旧厂商偏好迁移到新默认型号", () => {
    expect(normalizeModelProvider("deepseek-v4-pro")).toBe("deepseek-v4-pro");
    expect(normalizeModelProvider("qwen3.8-flash")).toBe("qwen3.8-flash");
    expect(normalizeModelProvider("deepseek")).toBe("deepseek-flash");
    expect(normalizeModelProvider("lingxi")).toBe("qwen3.7-plus");
    expect(normalizeModelProvider(" ")).toBe("auto");
    expect(normalizeModelProvider("future-model")).toBe("future-model");
  });

  describe("normalizeTheme", () => {
    it("应正确归一化主题字符串", () => {
      expect(normalizeTheme("light")).toBe("light");
      expect(normalizeTheme("dark")).toBe("dark");
      expect(normalizeTheme("random")).toBe("light");
      expect(normalizeTheme(null)).toBe("light");
    });
  });

  describe("previewFromContent", () => {
    it("处理纯文本内容", () => {
      expect(previewFromContent(" Hello ")).toBe("Hello");
    });

    it("处理结构化消息片段", () => {
      const content: ApiMessage["content"] = [
        { type: "text", text: "Part 1" },
        { type: "image_url", image_url: { url: "..." } },
        { type: "text", text: "Part 2" },
      ];
      expect(previewFromContent(content)).toBe("Part 1 Part 2");
    });

    it("只有图片时返回图片摘要", () => {
      const content: ApiMessage["content"] = [
        { type: "image_url", image_url: { url: "..." } },
        { type: "image_url", image_url: { url: "..." } },
      ];
      expect(previewFromContent(content)).toBe("[图片] 2 张");
    });
  });

  describe("shorten", () => {
    it("正确截断长文本并添加省略号", () => {
      expect(shorten("A".repeat(100), 10)).toBe("A".repeat(10) + "...");
      expect(shorten("Short text", 20)).toBe("Short text");
    });

    it("压缩空白字符", () => {
      expect(shorten("  Many    Spaces  ")).toBe("Many Spaces");
    });
  });

  describe("createConversationRecord", () => {
    it("应生成符合结构的初始化会话对象", () => {
      const conv = createConversationRecord("test-id", "Test Title");
      expect(conv.id).toBe("test-id");
      expect(conv.title).toBe("Test Title");
      expect(Array.isArray(conv.messages)).toBe(true);
      expect(conv.isStreaming).toBe(false);
    });
  });

  describe("deriveConversationPatch", () => {
    it("基于首条用户消息推导标题和预览", () => {
      const conversation: Conversation = {
        ...createConversationRecord(),
        chatHistory: [
          {
            role: "user",
            content:
              "这是一条非常非常长的问题，长度已经超过了二十四个字符的限制",
          },
          { role: "assistant", content: "这是回答" },
        ],
      };

      const patch = deriveConversationPatch(conversation);
      expect(patch.title).toBe(
        "这是一条非常非常长的问题，长度已经超过了二十四个...",
      );
      expect(patch.lastMessagePreview).toBe("这是回答");
    });

    it("应使用 UI 消息生成标题，避免内部文件 Prompt 污染会话摘要", () => {
      const conversation: Conversation = {
        ...createConversationRecord(),
        messages: [
          {
            id: "user-1",
            role: "user",
            text: "讲解一下协商缓存",
          },
          {
            id: "assistant-1",
            role: "assistant",
            text: "协商缓存主要依赖 ETag 和 Last-Modified。",
          },
        ],
        chatHistory: [
          {
            role: "user",
            content:
              "以下是用户上传的文本文件材料，请把它们作为回答的上下文资源。\n\n用户问题：讲解一下协商缓存",
          },
          {
            role: "assistant",
            content: "协商缓存主要依赖 ETag 和 Last-Modified。",
          },
        ],
      };

      const patch = deriveConversationPatch(conversation);

      expect(patch.title).toBe("讲解一下协商缓存");
      expect(patch.lastMessagePreview).toBe(
        "协商缓存主要依赖 ETag 和 Last-Modified。",
      );
    });
  });

  describe("sortConversationList", () => {
    it("应将置顶会话排在普通会话前，并按置顶时间排序", () => {
      const items: ConversationListItem[] = [
        {
          id: "normal-new",
          title: "普通新会话",
          createdAt: 1,
          updatedAt: 30,
          isPinned: false,
          pinnedAt: null,
        },
        {
          id: "pinned-old",
          title: "较早置顶",
          createdAt: 1,
          updatedAt: 10,
          isPinned: true,
          pinnedAt: 100,
        },
        {
          id: "pinned-new",
          title: "较晚置顶",
          createdAt: 1,
          updatedAt: 5,
          isPinned: true,
          pinnedAt: 200,
        },
      ];

      expect(sortConversationList(items).map((item) => item.id)).toEqual([
        "pinned-new",
        "pinned-old",
        "normal-new",
      ]);
      expect(items.map((item) => item.id)).toEqual([
        "normal-new",
        "pinned-old",
        "pinned-new",
      ]);
    });
  });
});
