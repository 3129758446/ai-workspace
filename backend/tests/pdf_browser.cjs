const { chromium, expect } = require("@playwright/test");
const { randomUUID } = require("node:crypto");
const { readFile } = require("node:fs/promises");

// 运行 PDF 上传、检索、引用跳页和成果导出的浏览器联调。
async function main() {
  if (!process.env.TEST_FRONTEND_URL || !process.env.TEST_PDF_FIXTURE) {
    throw new Error("Set TEST_FRONTEND_URL and TEST_PDF_FIXTURE for the isolated PDF integration.");
  }
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: process.env.TEST_FRONTEND_URL });
    const account = await context.request.post("/local-api/auth/register", {
      data: { username: "pdf-browser-" + randomUUID(), password: randomUUID() },
    });
    expect(account.status()).toBe(201);
    const created = await context.request.post("/local-api/workspaces", { data: { name: "PDF study" } });
    expect(created.status()).toBe(201);
    const { workspace } = await created.json();
    const page = await context.newPage();
    const title = "launch-review.pdf";
    const original = await readFile(process.env.TEST_PDF_FIXTURE);
    const question = "What is the launch approval code?";
    await page.goto("/documents");
    await page.getByLabel("选择文档").setInputFiles({ name: title, mimeType: "application/pdf", buffer: original });
    await expect(page.getByRole("row", { name: /launch-review/ })).toContainText("可检索 · 3 页", { timeout: 20_000 });

    // 选择已上传的 PDF 发起问答，并返回会话地址。
    async function ask() {
      await page.goto("/");
      await page.locator("#messageInput").fill(question);
      await page.getByRole("combobox", { name: "本轮资料模式" }).click();
      await page.getByRole("option", { name: "指定资料", exact: true }).click();
      await page.getByRole("button", { name: "空间资料", exact: true }).click();
      await page.getByRole("checkbox", { name: title }).check();
      await page.getByRole("button", { name: "完成", exact: true }).click();
      await page.locator("#sendBtn").click();
      await expect(page).toHaveURL(/\/chat\/[^/]+$/);
      await expect(page.locator(".bubble.ai")).toContainText("AURORA-739", { timeout: 20_000 });
      return page.url();
    }

    const first = await ask();
    const reference = page.getByRole("link", { name: title, exact: true }).first();
    await expect(reference).toHaveAttribute("href", /[?&]page=3(?:&|$)/);
    await reference.click();
    await expect(page.getByLabel("PDF 第 3 页")).toBeVisible();
    await expect(page.getByText("第 3 / 3 页")).toBeVisible();
    await page.getByRole("button", { name: "上一页" }).click();
    await expect(page.getByLabel("PDF 第 2 页")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("page")).toBe("2");

    const second = await ask();
    expect(second).not.toBe(first);
    await page.getByRole("button", { name: "保存为成果", exact: true }).click();
    await page.getByLabel("保存标题").fill("Launch verification");
    await page.getByRole("button", { name: "确认保存", exact: true }).click();
    await page.getByRole("link", { name: "查看成果", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Launch verification" })).toBeVisible();
    await page.reload();
    await expect(page.getByText("The launch approval code is AURORA-739.", { exact: true })).toBeVisible();
    const downloadReady = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出 Markdown", exact: true }).click();
    const download = await downloadReady;
    const markdown = await readFile(await download.path(), "utf8");
    expect(markdown).toContain("第 3 页");
    expect(markdown).toContain("The launch approval code is AURORA-739.");
    await page.getByRole("link", { name: title, exact: true }).click();
    await expect(page.getByLabel("PDF 第 3 页")).toBeVisible();

    const list = await context.request.get("/local-api/workspaces/" + workspace.id + "/documents");
    expect((await list.json()).items).toHaveLength(1);
    console.log("PDF browser integration passed: real file, vectors, page jump, reuse, and artifact export.");
  } finally {
    await browser.close();
  }
}

main().catch(/* 输出 PDF 联调失败原因，并设置非零退出码。 */ (error) => {
  console.error(error);
  process.exitCode = 1;
});
