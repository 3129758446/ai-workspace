import { useEffect, useState } from "react";
import contentStyles from "./ContentEditor.module.css";
import { renderMarkdownToHtml } from "../../utils/markdown";

/**
 * 通过共享工具异步解析并净化笔记或成果正文，等待依赖或渲染失败时直接展示原文。
 * 解析结束后仅更新仍有效的 effect，避免旧正文的渲染结果覆盖当前正文。
 */
export function MarkdownBody({ body }: { body: string }) {
  const [html, setHtml] = useState<string>();
  useEffect(() => {
    let active = true;
    void renderMarkdownToHtml(body).then((value) => {
      if (active) setHtml(value);
    }).catch(() => { /* The plain Markdown remains visible if rendering fails. */ });
    return () => { active = false; };
  }, [body]);
  return html === undefined ? <pre className={contentStyles.raw}>{body}</pre> :
    <div className="markdown-body" dangerouslySetInnerHTML={{ __html: html }} />;
}
