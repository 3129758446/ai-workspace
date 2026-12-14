import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activateWorkspace, getWorkspaceScope } from "../../../api/workspaceFetch";
import { DocumentsPage } from "../DocumentsPage";
import { resetDocumentCatalog } from "../../../store/documents/documentCatalogStore";

const file = { id: "shared", name: "当前空间.md", size: 12, type: "text/markdown", createdAt: 1 };

function renderPage(location: string) {
  render(<MemoryRouter initialEntries={[location]}>
    <Routes>
      <Route element={<DocumentsPage />} path="/documents" />
    </Routes>
  </MemoryRouter>);
}

describe("DocumentsPage", () => {
  beforeEach(() => {
    activateWorkspace("current");
    resetDocumentCatalog();
  });

  afterEach(() => {
    activateWorkspace();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does not resolve a link from another workspace against a same-ID local document", async () => {
    const fetch = vi.fn(async (path: string) => path === "/local-api/workspace-documents"
      ? Response.json({ items: [file] }) : Response.json({ text: "当前空间正文" }));
    vi.stubGlobal("fetch", fetch);

    renderPage("/documents?file=shared&workspace=other");

    expect(await screen.findByText("此文档属于其他工作空间。切换到来源空间后再打开。")).toBeVisible();
    expect(await screen.findByRole("link", { name: `预览 ${file.name}` })).toHaveAttribute(
      "href", "/documents?file=shared&workspace=current",
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("deletes a document in the active workspace and closes its preview after confirmation", async () => {
    let exists = true;
    const fetch = vi.fn(async (path: string, options?: RequestInit) => {
      if (path === "/local-api/workspace-documents") return Response.json({ items: exists ? [file] : [] });
      if (options?.method === "DELETE") {
        expect(new Headers(options.headers).get("X-Workspace-Id")).toBe(getWorkspaceScope()?.id);
        exists = false;
        return new Response(null, { status: 204 });
      }
      return Response.json({ text: "当前空间正文" });
    });
    vi.stubGlobal("fetch", fetch);
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);

    renderPage("/documents?file=shared");

    expect(await screen.findByText("当前空间正文")).toBeVisible();
    const remove = screen.getByRole("button", { name: `删除 ${file.name}` });
    fireEvent.click(remove);
    expect(exists).toBe(true);
    fireEvent.click(remove);

    expect(await screen.findByText("暂无文档。")).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("region", { name: "文档预览" })).not.toBeInTheDocument());
    expect(confirm).toHaveBeenCalledTimes(2);
  });
});
