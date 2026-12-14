import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { fetchDocuments, type DocumentListItem } from "../../../api/documents";
import { resetDocumentCatalog } from "../documentCatalogStore";
import { useDocumentCatalog } from "../../../hooks/documents/useDocumentCatalog";

vi.mock("../../../api/documents", () => ({ fetchDocuments: vi.fn() }));

const file = { id: "pdf", name: "report.pdf", size: 22, type: "application/pdf", createdAt: 1 } as const;

afterEach(() => {
  resetDocumentCatalog();
  vi.resetAllMocks();
});

it("does not overlap polls for the same document catalog", async () => {
  const fetch = vi.mocked(fetchDocuments);
  const { result } = renderHook(() => useDocumentCatalog(false));
  let finish!: (files: DocumentListItem[]) => void;
  fetch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  fetch.mockResolvedValue([{ ...file, status: "processing" }]);
  const first = result.current.poll();
  await act(async () => { await result.current.poll(); });
  expect(fetch).toHaveBeenCalledTimes(1);

  await act(async () => {
    finish([{ ...file, status: "ready" }]);
    await first;
  });
  expect(result.current.files[0].status).toBe("ready");
});

it("allows a new catalog to poll while an old space response is pending", async () => {
  const fetch = vi.mocked(fetchDocuments);
  const { result } = renderHook(() => useDocumentCatalog(false));
  let finish!: (files: DocumentListItem[]) => void;
  fetch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  fetch.mockResolvedValue([{ ...file, id: "current", status: "ready" }]);
  const old = result.current.poll();
  act(resetDocumentCatalog);
  await act(async () => { await result.current.poll(); });
  await act(async () => {
    finish([{ ...file, status: "processing" }]);
    await old;
  });
  expect(result.current.files.map(({ id }) => id)).toEqual(["current"]);
});
