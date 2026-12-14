import { contentKinds } from "../constants";
import type { WorkspaceContent } from "../types/contents";

function escapeMarkdown(text: string) {
  return text.replace(/[\r\n]+/g, " ").replace(/[\\`*_{}[\]<>!#|~]/g, "\\$&");
}

/** 导出原始 Markdown 和来源快照，源文件失效时仍保留名称、页码或片段位置。 */
export function exportWorkspaceMarkdown(content: WorkspaceContent) {
  const sources = content.sources.map(({ name, chunk, available, page, excerpt }, index) =>
    `${index + 1}. ${escapeMarkdown(name || "文档")} · ${page ? "第 " + page + " 页" : "片段 " + chunk}${available ? "" : "（来源不可用）"}${excerpt ? " — " + escapeMarkdown(excerpt) : ""}`);
  const sections = [`# ${escapeMarkdown(content.title)}`, content.body];
  if (sources.length) sections.push(`## 来源\n\n${sources.join("\n")}`);

  const url = URL.createObjectURL(new Blob([`${sections.join("\n\n")}\n`], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${content.title.replace(/[<>:"/\\|?*\p{Cc}]/gu, "_").trim() || contentKinds[content.kind].label}.md`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
