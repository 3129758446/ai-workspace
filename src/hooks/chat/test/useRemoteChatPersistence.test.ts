import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as remote from "../../../api/conversations";
import { useChatStore } from "../../../store";
import { createConversationRecord, makeListItem } from "../../../store/chat/chatStore.helpers";
import { useRemoteChatPersistence } from "../useRemoteChatPersistence";

vi.mock("../../../api/conversations", () => ({
  deleteRemoteConversation: vi.fn(),
  fetchConversation: vi.fn(),
  fetchConversationList: vi.fn(),
  saveRemoteConversation: vi.fn(),
  renameRemoteConversation: vi.fn(),
  updateRemoteConversationPin: vi.fn(),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  useChatStore.setState({ currentConversationId: null, conversationList: [], conversations: {} });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("新会话等待首次保存成功后才可读取详情，已保存的会话仍会加载", async () => {
  const existing = createConversationRecord("existing");
  vi.mocked(remote.fetchConversationList).mockResolvedValue({ items: [makeListItem(existing)] });
  vi.mocked(remote.fetchConversation).mockImplementation(async (id) => ({
    conversation: createConversationRecord(id),
  }));
  let finishSave!: () => void;
  vi.mocked(remote.saveRemoteConversation).mockReturnValueOnce(
    new Promise<void>((resolve) => { finishSave = resolve; }),
  );

  const { unmount } = renderHook(() => useRemoteChatPersistence());
  await act(async () => {});
  let newId = "";
  act(() => { newId = useChatStore.getState().createConversation(); });
  expect(remote.fetchConversation).not.toHaveBeenCalledWith(newId);

  await act(async () => { await vi.advanceTimersByTimeAsync(800); });
  expect(remote.saveRemoteConversation).toHaveBeenCalledWith(newId, expect.anything());
  await act(async () => { useChatStore.getState().switchConversation(existing.id); });
  expect(remote.fetchConversation).toHaveBeenCalledWith(existing.id);
  await act(async () => { useChatStore.getState().switchConversation(newId); });
  expect(remote.fetchConversation).not.toHaveBeenCalledWith(newId);

  await act(async () => { finishSave(); });
  await act(async () => { useChatStore.getState().switchConversation(existing.id); });
  await act(async () => { useChatStore.getState().switchConversation(newId); });
  expect(remote.fetchConversation).toHaveBeenCalledWith(newId);
  unmount();
});

it("重命名尚未加载详情的会话只更新标题", async () => {
  const existing = createConversationRecord("existing");
  vi.mocked(remote.fetchConversationList).mockResolvedValue({ items: [makeListItem(existing)] });
  renderHook(() => useRemoteChatPersistence());
  await act(async () => {});

  act(() => useChatStore.getState().renameConversation(existing.id, "新标题"));
  await act(async () => { await vi.advanceTimersByTimeAsync(800); });

  expect(remote.renameRemoteConversation).toHaveBeenCalledWith(existing.id, "新标题");
  expect(remote.saveRemoteConversation).not.toHaveBeenCalled();
});

it("连续流式更新时保存会话快照，由文档接口独立维护附件", async () => {
  vi.mocked(remote.fetchConversationList).mockResolvedValue({ items: [] });
  renderHook(() => useRemoteChatPersistence());
  await act(async () => {});
  let id = "";
  const file = { id: "doc", name: "纪要.md", size: 8, type: "text/markdown", extension: "md", text: "会议纪要", createdAt: 1 };
  act(() => {
    id = useChatStore.getState().createConversation();
    useChatStore.setState(({ conversations }) => ({
      conversations: { ...conversations, [id]: { ...conversations[id], documentFiles: [file] } },
    }));
    useChatStore.getState().addUiMessage(id, { id: "ai", role: "assistant", text: "" });
  });

  for (let index = 0; index < 5; index++) {
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    act(() => useChatStore.getState().updateUiMessageText(id, "ai", String(index)));
  }
  expect(remote.saveRemoteConversation).toHaveBeenCalledWith(id, expect.objectContaining({ id }));
  expect(vi.mocked(remote.saveRemoteConversation).mock.calls.at(-1)?.[1]).not.toHaveProperty("documentFiles");
});

it("保留保存失败的会话，让成果保存或空间切换可以重试", async () => {
  vi.mocked(remote.fetchConversationList).mockResolvedValue({ items: [] });
  const save = vi.mocked(remote.saveRemoteConversation);
  save.mockRejectedValueOnce(new Error("connection closed")).mockResolvedValueOnce(undefined);
  const { result } = renderHook(() => useRemoteChatPersistence());
  await act(async () => {});
  let id = "";
  act(() => { id = useChatStore.getState().createConversation(); });

  await act(async () => {
    await expect(result.current.flushWrites()).rejects.toThrow("会话同步失败");
  });
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => { await result.current.flushWrites(); });
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(id, expect.objectContaining({ id }));
});

it("保存屏障等待写入期间排队的最新会话快照", async () => {
  vi.mocked(remote.fetchConversationList).mockResolvedValue({ items: [] });
  let resolveFirstSave!: () => void;
  const save = vi.mocked(remote.saveRemoteConversation).mockReturnValueOnce(
    new Promise<void>((resolve) => { resolveFirstSave = resolve; }),
  ).mockResolvedValue(undefined);
  const { result } = renderHook(() => useRemoteChatPersistence());
  await act(async () => {});

  let id = "";
  act(() => { id = useChatStore.getState().createConversation(); });
  const flushed = result.current.flushWrites();
  await act(async () => {});
  expect(save).toHaveBeenCalledTimes(1);

  act(() => useChatStore.getState().renameConversation(id, "最后一次改名"));
  await act(async () => {
    resolveFirstSave();
    await flushed;
  });
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(id, expect.objectContaining({ title: "最后一次改名" }));
});

it("在首次保存完成后才提交新会话的置顶请求", async () => {
  vi.mocked(remote.fetchConversationList).mockResolvedValue({ items: [] });
  let finishSave!: () => void;
  vi.mocked(remote.saveRemoteConversation).mockReturnValueOnce(
    new Promise<void>((resolve) => { finishSave = resolve; }),
  );
  renderHook(() => useRemoteChatPersistence());
  await act(async () => {});
  let id = "";
  act(() => { id = useChatStore.getState().createConversation(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(800); });
  act(() => useChatStore.getState().toggleConversationPinned(id));
  await act(async () => { await vi.advanceTimersByTimeAsync(800); });
  expect(remote.updateRemoteConversationPin).not.toHaveBeenCalled();
  await act(async () => { finishSave(); });
  expect(remote.updateRemoteConversationPin).toHaveBeenCalledWith(id, true, expect.any(Number));
});

it("删除会话后丢弃先前发出的失败置顶请求", async () => {
  const existing = createConversationRecord("existing");
  vi.mocked(remote.fetchConversationList).mockResolvedValue({ items: [makeListItem(existing)] });
  let rejectPin!: (cause: Error) => void;
  vi.mocked(remote.updateRemoteConversationPin).mockReturnValueOnce(
    new Promise<void>((_, reject) => { rejectPin = reject; }),
  );
  const { result } = renderHook(() => useRemoteChatPersistence());
  await act(async () => {});
  act(() => useChatStore.getState().toggleConversationPinned(existing.id));
  await act(async () => { await vi.advanceTimersByTimeAsync(800); });
  act(() => useChatStore.getState().deleteConversation(existing.id));
  await act(async () => {
    rejectPin(new Error("404"));
    await result.current.flushWrites();
  });
  expect(remote.updateRemoteConversationPin).toHaveBeenCalledTimes(1);
  expect(remote.deleteRemoteConversation).toHaveBeenCalledWith(existing.id);
});

