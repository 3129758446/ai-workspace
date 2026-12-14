import { describe, expect, it, vi } from "vitest";

import { createMarkdownPreviewRenderer, enhanceCodeBlocks, renderMarkdownToHtml } from "../markdown";

describe("renderMarkdownToHtml", () => {
  it("keeps GFM and HTML sanitization on the plain Markdown path", async () => {
    const html = await renderMarkdownToHtml([
      "| 字段 | 值 |", "| --- | --- |", "| 名称 | **示例** |", "", "第一行", "第二行", "",
      "<img src=x onerror=alert(1)><script>alert(1)</script>",
    ].join("\n"));
    expect(html).toContain("<table>");
    expect(html).toContain("<strong>示例</strong>");
    expect(html).toContain("第一行<br>第二行");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<script");
  });

  it("renders inline LaTeX math", async () => {
    const html = await renderMarkdownToHtml(
      "浮力公式是 $F_{\\text{浮}} = \\rho_{\\text{流体}} \\cdot V_{\\text{排}} \\cdot g$。",
    );

    expect(html).toContain("katex");
    expect(html).toContain("F");
    expect(html).not.toContain("$F_{");
  });

  it("renders block LaTeX math", async () => {
    const html = await renderMarkdownToHtml(
      "$$\nF_{\\text{浮}} = \\rho_{\\text{流体}} \\cdot V_{\\text{排}} \\cdot g\n$$",
    );

    expect(html).toContain("katex-display");
    expect(html).not.toContain("$$");
  });

  it("renders a math-only line that only has an opening dollar delimiter", async () => {
    const html = await renderMarkdownToHtml(
      "$ F_{\\text{浮}} = \\rho_{\\text{流体}} \\cdot V_{\\text{排}} \\cdot g",
    );

    expect(html).toContain("katex-display");
    expect(html).not.toContain("$ F_{");
  });

  it("leaves math-like text in code and unfinished expressions intact", async () => {
    const html = await renderMarkdownToHtml([
      "~~~text", "$ x^2", "$$", "x^2", "$$", "~~~", "", "$$", "x^2",
    ].join("\n"));
    expect(html).toContain("$ x^2");
    expect(html).not.toContain("katex");
  });

  it("finds a standalone formula after paragraph text", async () => {
    const html = await renderMarkdownToHtml("结果如下\n$ x^2 + 1\n\n解释");
    expect(html).toContain("<p>结果如下</p>");
    expect(html).toContain("katex-display");
    expect(html).toContain("<p>解释</p>");
  });

  it("sanitizes the HTML rendered alongside formulas", async () => {
    const html = await renderMarkdownToHtml("$x^2$\n\n<img src=x onerror=alert(1)><script>alert(1)</script>");
    expect(html).toContain("katex");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<script");
  });
});

it("exposes only sanitized DOM nodes for the streaming preview", async () => {
  const markdown = "$x^2$\n\n<img src=x onerror=alert(1)><script>alert(1)</script>";
  const render = createMarkdownPreviewRenderer(new AbortController().signal);
  const container = document.createElement("div");
  container.append(...await render(markdown));
  expect(container.querySelector(".katex")).not.toBeNull();
  expect(container.querySelector("img")).toHaveAttribute("src", "x");
  expect(container.querySelector("[onerror], script")).toBeNull();
});

describe("long Markdown preview cache", () => {
  const padding = "一段用于保持长回复长度的正文。\n\n".repeat(105);

  function asHtml(nodes: Node[]): string {
    const container = document.createElement("div");
    for (const node of nodes) container.append(node.cloneNode(true));
    return container.innerHTML;
  }

  it("reuses sanitized prefix nodes and preserves the full Markdown result", async () => {
    const render = createMarkdownPreviewRenderer(new AbortController().signal);
    const prefix = "# 标题\n\n[链接](javascript:example)\n\n" + padding;
    const before = await render(prefix + "进行中");
    const text = prefix + "进行中的正文";
    const after = await render(text);
    expect(after[0]).toBe(before[0]);
    expect(after.at(-2)).not.toBe(before.at(-2));
    expect(asHtml(after)).toBe(await renderMarkdownToHtml(text));
    expect(asHtml(after)).not.toContain("javascript:");
  });

  it("invalidates the prefix when a late reference changes earlier rendered HTML", async () => {
    const render = createMarkdownPreviewRenderer(new AbortController().signal);
    const text = "[资料][source]\n\n" + padding + "正在阅读";
    const before = await render(text);
    const withReference = text + "\n\n[source]: /documents?file=1";
    const after = await render(withReference);
    expect(after[0]).not.toBe(before[0]);
    expect(asHtml(after)).toBe(await renderMarkdownToHtml(withReference));
    expect(asHtml(after)).toContain('href="/documents?file=1"');
  });

  it("falls back to whole-document sanitization for raw HTML", async () => {
    const controller = new AbortController();
    const render = createMarkdownPreviewRenderer(controller.signal);
    await render("# 标题\n\n" + padding + "正文");
    const withHtml = "# 标题\n\n" + padding + '<div><img src="x" onerror="alert(1)"></div>';
    const html = asHtml(await render(withHtml));
    expect(html).toBe(await renderMarkdownToHtml(withHtml));
    expect(html).not.toContain("onerror");

    const singleBlock = "一段较长的正文。".repeat(200);
    expect(asHtml(await render(singleBlock))).toBe(await renderMarkdownToHtml(singleBlock));
  });

  it("drops an uncached preview aborted while the parser is loading", async () => {
    const controller = new AbortController();
    const render = createMarkdownPreviewRenderer(controller.signal);
    const pending = render("短消息");
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect(render(padding)).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("enhanceCodeBlocks", () => {
  it("falls back to selection when the clipboard API rejects and restores the copy button focus", async () => {
    const container = document.createElement("div");
    container.innerHTML = '<pre><code>  const value = 1;</code></pre>';
    document.body.appendChild(container);
    const writeText = vi.fn().mockRejectedValue(new Error("Clipboard permission denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const previousExecCommand = Object.getOwnPropertyDescriptor(document, "execCommand");
    const execCommand = vi.fn(() => {
      expect(document.activeElement).toBeInstanceOf(HTMLTextAreaElement);
      expect((document.activeElement as HTMLTextAreaElement).value).toBe("  const value = 1;");
      return true;
    });
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    try {
      await enhanceCodeBlocks(container);
      const button = container.querySelector<HTMLButtonElement>(".copy-btn")!;
      button.focus();
      button.click();
      await vi.waitFor(() => expect(button.textContent).toBe("已复制"));
      expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
      expect(document.activeElement).toBe(button);
    } finally {
      if (previousExecCommand) Object.defineProperty(document, "execCommand", previousExecCommand);
      else Reflect.deleteProperty(document, "execCommand");
      vi.unstubAllGlobals();
      container.remove();
    }
  });

  it("adds copy buttons immediately, highlights an alias, and leaves unknown languages plain", async () => {
    const container = document.createElement("div");
    container.innerHTML = '<pre><code class="language-ts">const count: number = 1;</code></pre>' +
      '<pre><code class="language-unknown">  keep indentation</code></pre>';
    document.body.appendChild(container);

    try {
      const first = enhanceCodeBlocks(container);
      const second = enhanceCodeBlocks(container);
      expect(container.querySelectorAll(".copy-btn")).toHaveLength(2);
      await Promise.all([first, second]);

      expect(container.querySelector(".language-ts .hljs-keyword")?.textContent).toBe("const");
      const unknown = container.querySelector(".language-unknown");
      expect(unknown?.classList.contains("hljs")).toBe(false);
      expect(unknown?.textContent).toBe("  keep indentation");
    } finally {
      container.remove();
    }
  });
});
