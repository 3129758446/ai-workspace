import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteRemoteConversation,
  fetchConversation,
  fetchConversationList,
  renameRemoteConversation,
  saveRemoteConversation,
  updateRemoteConversationPin,
} from "../conversations";
import type { ConversationDraft } from "../../types/chat";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

const sampleConversation: ConversationDraft = {
  id: "conv-1",
  title: "Test",
  createdAt: 1,
  updatedAt: 2,
  draftInput: "",
  messages: [],
  chatHistory: [],
  documentFiles: [],
};

describe("fetchConversationList", () => {
  it("returns the items array from the backend", async () => {
    const items = [{ id: "conv-1", title: "Test", createdAt: 1, updatedAt: 2 }];
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items }),
    });

    await expect(fetchConversationList()).resolves.toEqual({ items });
    expect(fetchMock).toHaveBeenCalledWith("/local-api/conversation-list");
  });

  it("throws on non-ok response", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
    await expect(fetchConversationList()).rejects.toThrow("500");
  });
});

describe("fetchConversation", () => {
  it("returns the conversation from the backend", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ conversation: sampleConversation }),
    });

    await expect(fetchConversation("conv-1")).resolves.toEqual({
      conversation: sampleConversation,
    });
    expect(fetchMock).toHaveBeenCalledWith("/local-api/conversations/conv-1");
  });

  it("throws with status on 404", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404 });
    try {
      await fetchConversation("noexist");
      expect.fail("Should have thrown");
    } catch (err: unknown) {
      expect((err as { status?: number }).status).toBe(404);
    }
  });
});

describe("saveRemoteConversation", () => {
  it("sends PUT with conversation body", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true });

    await saveRemoteConversation("conv-1", sampleConversation);

    expect(fetchMock).toHaveBeenCalledWith("/local-api/conversations/conv-1", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversation: sampleConversation }),
    });
  });
});

describe("renameRemoteConversation", () => {
  it("sends PATCH with title", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true });

    await renameRemoteConversation("conv-1", "New Title");

    expect(fetchMock).toHaveBeenCalledWith("/local-api/conversations/conv-1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "New Title" }),
    });
  });
});

describe("updateRemoteConversationPin", () => {
  it("sends a narrow PATCH that contains only pin metadata", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true });

    await updateRemoteConversationPin("conv-1", true, 123);

    expect(fetchMock).toHaveBeenCalledWith("/local-api/conversations/conv-1/pin", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isPinned: true, pinnedAt: 123 }),
    });
  });
});

describe("deleteRemoteConversation", () => {
  it("sends DELETE to conversation", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true });

    await deleteRemoteConversation("conv-1");

    expect(fetchMock).toHaveBeenCalledWith("/local-api/conversations/conv-1", {
      method: "DELETE",
    });
  });
});
