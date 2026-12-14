import DOMPurify from "dompurify";
import type { HLJSApi, LanguageFn } from "highlight.js";
import type { Marked, Tokens } from "marked";

type MathToken = Tokens.Generic & {
  type: "inlineMath" | "blockMath";
  raw: string;
  text: string;
  html?: string;
};

let markedRequest: Promise<typeof import("marked")> | undefined;
let plainMarked: Marked | undefined;
let mathMarked: Marked | undefined;
let katexRequest: Promise<typeof import("katex").default> | undefined;

const languageImports = new Map<string, () => Promise<{ default: LanguageFn }>>([
  ["bash", () => import("highlight.js/lib/languages/bash")],
  ["javascript", () => import("highlight.js/lib/languages/javascript")],
  ["json", () => import("highlight.js/lib/languages/json")],
  ["python", () => import("highlight.js/lib/languages/python")],
  ["sql", () => import("highlight.js/lib/languages/sql")],
  ["typescript", () => import("highlight.js/lib/languages/typescript")],
]);
const languageAliases = new Map([
  ["js", "javascript"], ["jsx", "javascript"],
  ["ts", "typescript"], ["tsx", "typescript"],
  ["py", "python"], ["sh", "bash"], ["shell", "bash"],
]);
const languageRequests = new Map<string, Promise<HLJSApi>>();
const highlighting = new WeakSet<HTMLElement>();

const FORBIDDEN_MARKDOWN_TAGS = [
  "button",
  "form",
  "input",
  "option",
  "select",
  "textarea",
];

const MARKDOWN_OPTIONS = { gfm: true, breaks: true };

function mathHtml(token: MathToken): string {
  return token.html ?? token.raw.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function loadMarked() {
  markedRequest ??= import("marked").catch((error: unknown) => {
    markedRequest = undefined;
    throw error;
  });
  return markedRequest;
}

async function loadPlainMarked(): Promise<Marked> {
  const { Marked } = await loadMarked();
  return plainMarked ??= new Marked(MARKDOWN_OPTIONS);
}

function createMathMarked(MarkedClass: typeof Marked): Marked {
  return new MarkedClass(MARKDOWN_OPTIONS, {
    extensions: [
      {
        name: "blockMath",
        level: "block",
        start(src) {
          return src.match(/^ {0,3}\$(?:\$[\t ]*$|[\t ]+[^$\n]*(?:\\[a-zA-Z]+|[_^{}])[^$\n]*$)/m)?.index;
        },
        tokenizer(src): MathToken | undefined {
          const closed = /^ {0,3}\$\$[ \t]*\n([\s\S]+?)\n {0,3}\$\$[ \t]*(?:\n|$)/.exec(src);
          // 兼容模型输出的独立「$ 公式」行。代码围栏由 Marked 原样处理。
          const loose = closed ? null : /^ {0,3}\$[ \t]+([^$\n]*(?:\\[a-zA-Z]+|[_^{}])[^$\n]*)(?:\n|$)/.exec(src);
          const match = closed ?? loose;
          if (match) return { type: "blockMath", raw: match[0], text: match[1].trim() };
        },
        renderer(token) {
          return mathHtml(token as MathToken) + "\n";
        },
      },
      {
        name: "inlineMath",
        level: "inline",
        start(src) {
          const index = src.indexOf("$");
          return index >= 0 ? index : undefined;
        },
        tokenizer(src): MathToken | undefined {
          const match = /^\$((?:\\.|[^\n$])+?)\$/.exec(src);
          if (match && match[1].trim()) return { type: "inlineMath", raw: match[0], text: match[1].trim() };
        },
        renderer(token) {
          return mathHtml(token as MathToken);
        },
      },
    ],
  });
}

function loadKatex() {
  katexRequest ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")])
    .then(([module]) => module.default).catch((error: unknown) => {
      katexRequest = undefined;
      throw error;
    });
  return katexRequest;
}

async function renderMathTokens(tokens: MathToken[]): Promise<void> {
  const katex = await loadKatex().catch(() => undefined);
  if (!katex) return;
  for (const token of tokens) {
    try {
      token.html = katex.renderToString(token.text, {
        displayMode: token.type === "blockMath",
        throwOnError: false,
      });
    } catch { /* Keep the escaped original expression if this formula fails. */ }
  }
}

function loadHighlighter(language: string, loadLanguage: () => Promise<{ default: LanguageFn }>) {
  const pending = languageRequests.get(language);
  if (pending) return pending;
  // 同一种语言的多个代码块共享下载与注册任务。
  const request = Promise.all([import("highlight.js/lib/core"), loadLanguage()]).then(([core, grammar]) => {
    core.default.registerLanguage(language, grammar.default);
    return core.default;
  }).catch((error: unknown) => {
    languageRequests.delete(language);
    throw error;
  });
  languageRequests.set(language, request);
  return request;
}

async function parseMarkdown(markdown: string): Promise<string> {
  if (!markdown.includes("$")) return (await loadPlainMarked()).parse(markdown, { async: false });

  const { Marked } = await loadMarked();
  const marked = mathMarked ??= createMathMarked(Marked);
  const tokens = marked.lexer(markdown);
  const formulas: MathToken[] = [];
  marked.walkTokens(tokens, (token) => {
    if (token.type === "blockMath" || token.type === "inlineMath") formulas.push(token as MathToken);
  });
  if (formulas.length) await renderMathTokens(formulas);
  return marked.parser(tokens);
}

/** 完整聊天回复、笔记和成果的渲染入口。公式排版完成后统一净化 HTML。 */
export async function renderMarkdownToHtml(markdown: string): Promise<string> {
  const html = await parseMarkdown(markdown);
  return DOMPurify.sanitize(html, { FORBID_TAGS: FORBIDDEN_MARKDOWN_TAGS });
}

const PREVIEW_CACHE_MIN_CHARS = 1_500;
const INDEPENDENT_MARKDOWN_BLOCKS = new Set(["space", "heading", "paragraph", "blockquote", "list", "table", "code", "hr", "def"]);

function sanitizedNodes(html: string): Node[] {
  const fragment = DOMPurify.sanitize(html, { FORBID_TAGS: FORBIDDEN_MARKDOWN_TAGS, RETURN_DOM_FRAGMENT: true });
  return Array.from(fragment.childNodes);
}

/** 为单条流式消息创建渲染器。调用方串行提交快照，气泡卸载时取消未完成的预览。 */
export function createMarkdownPreviewRenderer(signal: AbortSignal) {
  // 每个流式气泡单独持有缓存，其中的节点可以直接挂到当前气泡。
  const emptyPrefix: { html: string; nodes: Node[] } = { html: "", nodes: [] };
  let prefix = emptyPrefix;

  function renderUncached(html: string): Node[] {
    prefix = emptyPrefix;
    return sanitizedNodes(html);
  }

  return async (markdown: string): Promise<Node[]> => {
    signal.throwIfAborted();
    // 原始 HTML 可以跨 Markdown 块，含公式的内容也统一走全文净化。
    if (markdown.length < PREVIEW_CACHE_MIN_CHARS || markdown.includes("<") || markdown.includes("$")) {
      const html = await parseMarkdown(markdown);
      // 惰性依赖可能在结束或切换会话后才就绪，此时可以跳过 DOM 净化。
      signal.throwIfAborted();
      return renderUncached(html);
    }

    const marked = await loadPlainMarked();
    signal.throwIfAborted();
    const tokens = marked.lexer(markdown);
    if (!tokens.every(({ type }) => INDEPENDENT_MARKDOWN_BLOCKS.has(type))) {
      return renderUncached(marked.parser(tokens));
    }

    // 最后一个实际内容块可能被后续片段改写，每轮分别渲染和净化。
    let boundary = tokens.length - 1;
    while (boundary > 0 && tokens[boundary].type === "space") boundary -= 1;
    if (boundary <= 0) return renderUncached(marked.parser(tokens));

    // 比较全文分词后生成的 HTML，迟到的引用定义也能使前面的缓存失效。
    const stableHtml = marked.parser(tokens.slice(0, boundary));
    if (!stableHtml.startsWith(prefix.html)) prefix = emptyPrefix;
    if (stableHtml !== prefix.html) {
      prefix = {
        html: stableHtml,
        nodes: [...prefix.nodes, ...sanitizedNodes(stableHtml.slice(prefix.html.length))],
      };
    }
    return [...prefix.nodes, ...sanitizedNodes(marked.parser(tokens.slice(boundary)))];
  };
}

async function writeClipboardText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // 某些浏览器环境会拒绝异步剪贴板，仍可尝试选中文本后复制。
  }

  const focused = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    if (!document.execCommand?.("copy")) throw new Error("Copy failed");
  } finally {
    textarea.remove();
    if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true });
  }
}

function ensureCodeBlockWrapper(pre: HTMLElement): HTMLElement {
  const parent = pre.parentElement;
  if (parent?.classList.contains("code-block-wrapper")) return parent;

  const wrapper = document.createElement("div");
  wrapper.className = "code-block-wrapper";
  parent?.insertBefore(wrapper, pre);
  wrapper.appendChild(pre);
  return wrapper;
}

function getCodeLanguage(codeEl: HTMLElement): string {
  const languageClass = [...codeEl.classList].find((className) => className.startsWith("language-"));
  const language = languageClass?.slice("language-".length).toLowerCase() ?? "";
  return languageAliases.get(language) ?? language;
}

async function highlightCodeElement(codeEl: HTMLElement): Promise<void> {
  if (codeEl.classList.contains("hljs") || highlighting.has(codeEl)) return;
  const language = getCodeLanguage(codeEl);
  const loadLanguage = languageImports.get(language);
  if (!loadLanguage) return;

  const text = codeEl.textContent ?? "";
  highlighting.add(codeEl);
  try {
    const hljs = await loadHighlighter(language, loadLanguage);
    if (!codeEl.isConnected || codeEl.textContent !== text || getCodeLanguage(codeEl) !== language) return;
    codeEl.innerHTML = hljs.highlight(text, { language, ignoreIllegals: true }).value;
    codeEl.classList.add("hljs");
  } catch { /* Plain code and its copy button remain available. */ }
  finally { highlighting.delete(codeEl); }
}

function addCopyButton(wrapper: HTMLElement, codeElement: HTMLElement): void {
  if (wrapper.querySelector(".copy-btn")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "copy-btn";
  button.textContent = "复制";
  button.addEventListener("click", async () => {
    try {
      await writeClipboardText(codeElement.textContent ?? "");
      button.textContent = "已复制";
    } catch {
      button.textContent = "复制失败";
    }
    window.setTimeout(() => { button.textContent = "复制"; }, 1200);
  });
  wrapper.appendChild(button);
}

export async function enhanceCodeBlocks(container: HTMLElement): Promise<void> {
  const blocks = container.querySelectorAll<HTMLElement>("pre > code");
  await Promise.all(Array.from(blocks, (codeElement) => {
    const pre = codeElement.parentElement;
    if (!pre) return;
    addCopyButton(ensureCodeBlockWrapper(pre), codeElement);
    return highlightCodeElement(codeElement);
  }));
}
