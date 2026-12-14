import { afterEach, expect, it, vi } from "vitest";
import { activateWorkspace, getWorkspaceScope, isCurrentWorkspace, workspaceFetch } from "../workspaceFetch";

afterEach(() => {
  activateWorkspace();
  vi.unstubAllGlobals();
});

it("keeps a queued write in its original workspace after switching", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", fetchMock);
  activateWorkspace("first");
  const original = getWorkspaceScope();
  activateWorkspace("second");

  await workspaceFetch("/local-api/conversations/one", { method: "PUT" }, original);

  expect(new Headers(fetchMock.mock.calls[0][1].headers).get("X-Workspace-Id")).toBe("first");
  expect(isCurrentWorkspace(original)).toBe(false);
});

it("invalidates old results even after returning to the same workspace", () => {
  activateWorkspace("first");
  const original = getWorkspaceScope();
  activateWorkspace("second");
  activateWorkspace("first");

  expect(isCurrentWorkspace(original)).toBe(false);
});
