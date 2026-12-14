import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { activateWorkspace, getWorkspaceScope } from "../../../api/workspaceFetch";
import { SaveChatResponse } from "../SaveChatResponse";

const message = {
  id: "response", role: "assistant" as const, text: "回答与排版后的来源", answerText: "# 回答",
  sources: [
    { conversationId: "chat", workspaceId: "first", documentId: "doc", name: "同一空间.md", chunk: 2 },
    { conversationId: "chat", workspaceId: "second", documentId: "doc", name: "另一个空间.md", chunk: 5 },
  ],
};

function renderSave(flushWrites: () => Promise<void>, answer = message) {
  activateWorkspace("first");
  const scope = getWorkspaceScope()!;
  render(<MemoryRouter>
    <Routes>
      <Route element={<Outlet context={{ conversationPersistence: { flushWrites } }} />}>
        <Route index element={<SaveChatResponse message={answer} conversationId="chat" scope={scope} />} />
      </Route>
    </Routes>
  </MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "保存为成果" }));
}

function pendingWrite() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

afterEach(() => {
  activateWorkspace();
  vi.unstubAllGlobals();
});

it("waits for the source conversation to persist and submits the answer snapshot only once", async () => {
  const writes = pendingWrite();
  const flushWrites = vi.fn(() => writes.promise);
  const fetch = vi.fn(async () => Response.json({ content: { id: "result", kind: "artifact" } }));
  vi.stubGlobal("fetch", fetch);
  renderSave(flushWrites);
  const form = screen.getByLabelText("保存标题").closest("form")!;
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  expect(flushWrites).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();

  await act(async () => writes.resolve());
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith("/local-api/workspaces/first/contents", expect.objectContaining({
    method: "POST",
    body: JSON.stringify({
      kind: "artifact", title: "回答", body: "# 回答", conversationId: "chat", messageId: "response",
      sources: [{ documentId: "doc", chunk: 2, name: "同一空间.md" }],
    }),
  }));
  expect(await screen.findByRole("link", { name: "查看成果" })).toBeVisible();
});

it("does not post a save after switching workspaces while the source is being written", async () => {
  const writes = pendingWrite();
  const fetch = vi.fn(async () => Response.json({ content: { id: "result", kind: "artifact" } }));
  vi.stubGlobal("fetch", fetch);
  renderSave(() => writes.promise);
  fireEvent.click(screen.getByRole("button", { name: "确认保存" }));

  activateWorkspace("second");
  await act(async () => writes.resolve());

  expect(fetch).not.toHaveBeenCalled();
});

it("saves a bounded sample from older answers with too many references", async () => {
  const sources = Array.from({ length: 200 }, (_, index) => ({
    ...message.sources[0], chunk: index + 1, documentId: index < 100 ? "first-pdf" : "second-pdf",
  }));
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ content: { id: "result", kind: "artifact" } }));
  vi.stubGlobal("fetch", fetch);
  renderSave(async () => {}, { ...message, sources });
  fireEvent.click(screen.getByRole("button", { name: "确认保存" }));
  await screen.findByRole("link", { name: "查看成果" });
  const payload = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(payload.sources).toHaveLength(100);
  expect(payload.sources[0].chunk).toBe(1);
  expect(payload.sources.at(-1).chunk).toBe(200);
});
