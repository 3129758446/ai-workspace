const { chromium, expect } = require("@playwright/test");
const { randomUUID } = require("node:crypto");
const { readFile } = require("node:fs/promises");

// 运行工作空间、聊天和资料的浏览器联调，并清理会话与浏览器资源。
async function main() {
  const baseURL = process.env.TEST_FRONTEND_URL;
  if (!baseURL) throw new Error("Set TEST_FRONTEND_URL to the Vite instance connected to your isolated test API.");
  const browser = await chromium.launch();
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  let conversationPath;
  let headers;

  try {
    const health = await context.request.get("/local-api/health");
    expect(await health.json()).toEqual({ ok: true });
    const account = await context.request.post("/local-api/auth/register", {
      data: { username: `browser-${randomUUID()}`, password: randomUUID() },
    });
    expect(account.status()).toBe(201);
    const spaceResponse = await context.request.post("/local-api/workspaces", { data: { name: "前后端联调" } });
    expect(spaceResponse.status()).toBe(201);
    const { workspace } = await spaceResponse.json();
    headers = { "X-Workspace-Id": workspace.id };
    await page.route("**/local-api/chat/models", /* 为浏览器返回固定的可用模型目录。 */ (route) => route.fulfill({
      json: {
        items: [{ id: "qwen3.7-plus", label: "千问 3.7 Plus", group: "千问", supportsImages: true }],
        defaults: { text: "qwen3.7-plus", image: "qwen3.7-plus" },
      },
    }));
    const sourceText = "事务只有在提交后才会持久化。";
    const sourceName = "FastAPI 学习资料.md";
    await page.goto("/documents");
    await expect(page.getByRole("heading", { name: "文档资料" })).toBeVisible();
    await page.getByLabel("选择文档").setInputFiles({
      name: sourceName, mimeType: "text/markdown", buffer: Buffer.from(sourceText),
    });
    await expect(page.getByText(sourceName)).toBeVisible();
    const library = await context.request.get("/local-api/workspace-documents", { headers });
    expect(library.status()).toBe(200);
    const { items: files } = await library.json();
    expect(files.map(/* 从资料列表中提取文件名，供上传结果断言。 */ ({ name }) => name)).toEqual([sourceName]);
    const fileId = files[0].id;
    await page.route("**/local-api/chat/completions", /* 验证聊天请求的空间与资料，并返回模拟 SSE 回复。 */ (route) => {
      expect(route.request().headers()["x-workspace-id"]).toBe(workspace.id);
      expect(route.request().postDataJSON().documentIds).toEqual([fileId]);
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: [
          'data: {"choices":[{"delta":{"content":"迁移"}}]}',
          'data: {"choices":[{"delta":{"content":"联调成功"}}]}',
          "data: " + JSON.stringify({ sources: [{
            workspaceId: workspace.id, documentId: fileId, name: sourceName, chunk: 1,
          }] }),
          "data: [DONE]",
          "",
        ].join("\n\n"),
      });
    });

    const prompt = "迁移联调 " + Date.now();
    await page.goto("/");
    await page.locator("#messageInput").fill(prompt);
    await page.getByRole("combobox", { name: "本轮资料模式" }).click();
    await page.getByRole("option", { name: "指定资料", exact: true }).click();
    await page.getByRole("button", { name: "空间资料", exact: true }).click();
    await page.getByRole("checkbox", { name: sourceName }).check();
    await page.getByRole("button", { name: "完成", exact: true }).click();
    await page.locator("#sendBtn").click();
    await expect(page).toHaveURL(/\/chat\/[^/]+$/);
    conversationPath = "/local-api/conversations/" + page.url().split("/").at(-1);
    await expect(page.locator(".bubble.ai")).toContainText("迁移联调成功");
    await saveReply("笔记", "事务学习笔记");
    await expect.poll(/* 轮询已保存的会话快照，直到问题和回复都已写入。 */ async () => {
      const response = await context.request.get(conversationPath, { headers });
      if (!response.ok()) return false;
      const { conversation } = await response.json();
      const messages = JSON.stringify(conversation.messages);
      return messages.includes(prompt) && messages.includes("迁移联调成功");
    }).toBe(true);

    const list = await context.request.get("/local-api/conversation-list", { headers });
    const { items } = await list.json();
    expect(items.some(/* 判断会话列表是否包含当前聊天。 */ ({ id }) => conversationPath.endsWith("/" + encodeURIComponent(id)))).toBe(true);
    await page.evaluate(/* 清除浏览器本地状态，以验证页面从服务端恢复会话。 */ () => localStorage.clear());
    await page.reload();
    await expect(page.locator(".bubble.user")).toContainText(prompt);
    await expect(page.locator(".bubble.ai")).toContainText("迁移联调成功");

    // 将当前回复保存为指定内容类型并返回查看链接。
    async function saveReply(kind, title) {
      await page.getByRole("button", { name: `保存为${kind}`, exact: true }).click();
      await page.getByLabel("保存标题").fill(title);
      await page.getByRole("button", { name: "确认保存", exact: true }).click();
      const saved = page.getByRole("link", { name: `查看${kind}`, exact: true });
      await expect(saved).toBeVisible();
      return saved;
    }
    await (await saveReply("成果", "事务复习提纲")).click();
    await expect(page.getByRole("heading", { name: "事务复习提纲" })).toBeVisible();
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    await page.getByLabel("正文（Markdown）").fill("### 已核对\n\n事务提交后才会持久化。");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: "已核对" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "已核对" })).toBeVisible();
    const downloadReady = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出 Markdown", exact: true }).click();
    const download = await downloadReady;
    expect(download.suggestedFilename()).toBe("事务复习提纲.md");
    const markdown = await readFile(await download.path(), "utf8");
    expect(markdown).toContain("事务提交后才会持久化");
    expect(markdown).toContain(sourceName);

    await page.getByRole("link", { name: sourceName, exact: true }).click();
    await expect(page.getByText(sourceText)).toBeVisible();
    expect(new URL(page.url()).searchParams.get("workspace")).toBe(workspace.id);
    const removed = await context.request.delete(conversationPath, { headers });
    expect(removed.status()).toBe(204);
    conversationPath = undefined;
    await page.reload();
    await expect(page.getByText(sourceText)).toBeVisible();
    const otherResponse = await context.request.post("/local-api/workspaces", { data: { name: "独立空间" } });
    const { workspace: other } = await otherResponse.json();
    const foreign = await context.request.get(`/local-api/workspace-documents/${fileId}`, {
      headers: { "X-Workspace-Id": other.id },
    });
    expect(foreign.status()).toBe(404);
    const otherContents = await context.request.get(`/local-api/workspaces/${other.id}/contents`, {
      headers: { "X-Workspace-Id": other.id },
    });
    expect(otherContents.status()).toBe(200);
    expect(await otherContents.json()).toEqual({ items: [] });
    console.log("Browser integration passed: scoped sources, save, edit, reload, Markdown export, and file reuse.");
  } finally {
    try {
      if (conversationPath) await context.request.delete(conversationPath, { headers });
    } finally {
      await browser.close();
    }
  }
}

main().catch(/* 输出联调失败原因，并设置非零退出码。 */ (error) => {
  console.error(error);
  process.exitCode = 1;
});
