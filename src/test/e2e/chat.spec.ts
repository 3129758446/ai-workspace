import { test, expect, type Page } from "@playwright/test";

async function mockChatCompletion(page: Page) {
  await page.route("**/local-api/chat/completions", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: 'data: {"choices":[{"delta":{"content":"你好！我是灵犀 AI 助手，很高兴为你服务。"}}]}\n\ndata: [DONE]\n\n',
    });
  });
}

test.beforeEach(async ({ page }) => {
  await page.route("**/local-api/auth/me", (route) => route.fulfill({
    json: { user: { id: "tester", username: "tester" } },
  }));
  await page.route("**/local-api/workspace-documents", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/local-api/workspaces/*/contents?kind=artifact", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/local-api/workspaces", (route) => route.fulfill({
    json: { items: [{ id: "test-space", name: "测试工作空间", description: "", learningGoal: "", archivedAt: null }] },
  }));
  await page.route("**/local-api/conversation-list", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/local-api/chat/models", (route) => route.fulfill({
    json: {
      items: [{ id: "qwen3.7-plus", label: "千问 3.7 Plus", group: "千问", supportsImages: true }],
      defaults: { text: "qwen3.7-plus", image: "qwen3.7-plus" },
    },
  }));
});

async function installCleanTestStorage(page: Page) {
  await page.route("**/local-api/conversation-list", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await page.route("**/local-api/conversations/*", (route) =>
    route.fulfill({ status: route.request().method() === "GET" ? 404 : 204 }),
  );
  await page.context().addInitScript(() => {
    localStorage.clear();
  });
}

test("用户应该能从首页发起提问并获得回复", async ({ page }) => {
  await mockChatCompletion(page);
  await installCleanTestStorage(page);
  await page.goto("/");

  const message = page.locator("#messageInput");
  await message.fill("你好");
  const composition = await message.evaluate((input) => input.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", isComposing: true, bubbles: true, cancelable: true,
  })));
  expect(composition).toBe(true);
  await expect(page).toHaveURL(/\/$/);
  await page.click("#sendBtn");

  await expect(page).toHaveURL(/\/chat\//);
  await expect(page.locator(".bubble.ai")).toContainText("我是灵犀 AI 助手", {
    timeout: 10000,
  });
});

test("mobile chat keeps conversations collapsed until requested", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  await expect(page.locator(".mobile-chat-bar")).toBeVisible();
  await expect(page.locator(".sidebar-drawer")).not.toHaveClass(/open/);
  await expect(page.locator(".sidebar-backdrop")).not.toHaveClass(/open/);

  await page.getByRole("button", { name: "打开会话列表" }).click();

  await expect(page.locator(".sidebar-drawer")).toHaveClass(/open/);
  await expect(page.locator(".sidebar-backdrop")).toHaveClass(/open/);

  await page.mouse.click(382, 420);

  await expect(page.locator(".sidebar-drawer")).not.toHaveClass(/open/);
  await expect(page.locator(".sidebar-backdrop")).not.toHaveClass(/open/);
});

test("chat opens and applies preferences when local storage is unavailable", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get: () => { throw new DOMException("Storage access denied", "SecurityError"); },
    });
  });
  await page.goto("/");

  await expect(page.locator("#messageInput")).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "切换主题" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-theme", "dark");

  const model = page.getByRole("combobox", { name: "选择使用的模型" });
  await model.click();
  await page.getByRole("option", { name: "千问 3.7 Plus" }).click();
  await expect(model).toHaveText("千问 3.7 Plus");
});

test("mobile home prompt cards render as a 2x2 grid", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  const cards = page.locator(".quick-card");
  await expect(cards).toHaveCount(4);

  const boxes = await Promise.all(
    [0, 1, 2, 3].map((index) => cards.nth(index).boundingBox()),
  );
  boxes.forEach((box) => {
    expect(box).not.toBeNull();
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
    expect(box?.height ?? 0).toBeLessThanOrEqual(112);
  });
  expect(boxes[0]?.y).toBe(boxes[1]?.y);
  expect(boxes[2]?.y).toBe(boxes[3]?.y);
  expect(boxes[2]?.y ?? 0).toBeGreaterThan(boxes[0]?.y ?? 0);
});

test("mobile composer keeps model selector inside the viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  const selectBox = await page.locator(".model-select").boundingBox();
  const inputBox = await page.locator("#messageInput").boundingBox();
  expect(selectBox).not.toBeNull();
  expect(inputBox).not.toBeNull();
  expect((selectBox?.x ?? 0) + (selectBox?.width ?? 0)).toBeLessThanOrEqual(
    390,
  );
  expect((selectBox?.y ?? 0) + (selectBox?.height ?? 0)).toBeLessThanOrEqual(
    inputBox?.y ?? 0,
  );
  expect(selectBox?.x ?? 0).toBeGreaterThan(inputBox?.x ?? 0);
  const input = page.locator("#messageInput");
  await input.fill("第一行\n第二行\n第三行\n第四行\n第五行");
  await expect(input).toHaveCSS("overflow-y", "auto");
  await input.fill("一行");
  await expect(input).toHaveCSS("overflow-y", "hidden");
});

test("mobile header exposes the theme toggle", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  await expect(page.getByRole("button", { name: "切换主题" })).toBeVisible();
});

test("mobile chat virtualizes 500 historic messages and opens at the bottom", async ({
  page,
}) => {
  const conversationId = "scroll-check";
  const now = Date.now();
  const messages = Array.from({ length: 500 }, (_, index) => ({
    id: `message-${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    text: `Long message ${index + 1}\n`.repeat(10),
  }));

  await page.route("**/local-api/chat-state", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          state: {
            theme: "dark",
            modelProvider: "auto",
            currentConversationId: conversationId,
            orderedConversationIds: [conversationId],
            conversations: {
              [conversationId]: {
                id: conversationId,
                title: "Scroll check",
                createdAt: now,
                updatedAt: now,
                lastMessagePreview: "bottom",
                draftInput: "",
                messages,
                chatHistory: [],
              },
            },
          },
        }),
      });
      return;
    }

    await route.fulfill({ status: 204, body: "" });
  });

  // 新 API：侧边栏列表
  await page.route("**/local-api/conversation-list", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          { id: conversationId, title: "Scroll check", createdAt: now, updatedAt: now },
        ],
      }),
    });
  });

  // 新 API：会话详情
  await page.route(`**/local-api/conversations/${conversationId}`, async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          conversation: {
            id: conversationId,
            title: "Scroll check",
            createdAt: now,
            updatedAt: now,
            draftInput: "",
            messages,
            chatHistory: [],
            documentFiles: [],
          },
        }),
      });
      return;
    }
    await route.fulfill({ status: 204, body: "" });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/chat/${conversationId}`);

  await expect(page.locator(".message-row").last()).toContainText("Long message 500");
  expect(await page.locator(".message-row").count()).toBeLessThan(40);

  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollHeight - window.innerHeight - window.scrollY,
  )).toBeLessThanOrEqual(4);

  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.locator(".message-row").first()).toContainText("Long message 1");
  expect(await page.locator(".message-row").count()).toBeLessThan(40);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test("mobile chat keeps the window scrollbar pinned during streaming", async ({
  page,
}) => {
  const conversationId = "stream-scroll-check";
  const now = Date.now();

  await page.route("**/local-api/chat-state", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          state: {
            theme: "dark",
            modelProvider: "lingxi",
            currentConversationId: conversationId,
            orderedConversationIds: [conversationId],
            conversations: {
              [conversationId]: {
                id: conversationId,
                title: "Stream scroll check",
                createdAt: now,
                updatedAt: now,
                lastMessagePreview: "",
                draftInput: "",
                messages: Array.from({ length: 18 }, (_, index) => ({
                  id: `history-${index}`,
                  role: index % 2 === 0 ? "user" : "assistant",
                  text: `History message ${index + 1}\n`.repeat(8),
                })),
                chatHistory: [],
              },
            },
          },
        }),
      });
      return;
    }

    await route.fulfill({ status: 204, body: "" });
  });

  // 新 API：侧边栏列表
  await page.route("**/local-api/conversation-list", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          { id: conversationId, title: "Stream scroll check", createdAt: now, updatedAt: now },
        ],
      }),
    });
  });

  // 新 API：会话详情
  await page.route(`**/local-api/conversations/${conversationId}`, async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          conversation: {
            id: conversationId,
            title: "Stream scroll check",
            createdAt: now,
            updatedAt: now,
            draftInput: "",
            messages: Array.from({ length: 18 }, (_, index) => ({
              id: `history-${index}`,
              role: index % 2 === 0 ? "user" : "assistant",
              text: `History message ${index + 1}\n`.repeat(8),
            })),
            chatHistory: [],
            documentFiles: [],
          },
        }),
      });
      return;
    }
    await route.fulfill({ status: 204, body: "" });
  });

  await page.route("**/local-api/chat/completions", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: [
        'data: {"choices":[{"delta":{"content":"第一段\\n\\n"}}]}',
        "",
        `data: {"choices":[{"delta":{"content":"${"持续输出内容。".repeat(3000)}"}}]}`,
        "",
        "data: [DONE]",
        "",
        "",
      ].join("\n"),
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });

  await page.goto(`/chat/${conversationId}`);
  await expect(page.locator(".message-row")).toHaveCount(18);

  await page.locator("#messageInput").fill("continue");
  await page.click("#sendBtn");
  await expect(page.locator(".message-row")).toHaveCount(20);
  await page.waitForTimeout(1500);
  await expect(page.locator(".bubble.ai").last()).toContainText("持续输出内容", {
    timeout: 10000,
  });
  await page.waitForTimeout(120);

  const streamingDistanceFromBottom = await page.evaluate(() => {
    const distance =
      document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
    return {
      distance,
      bodyScrollHeight: document.body.scrollHeight,
      documentScrollHeight: document.documentElement.scrollHeight,
      windowScrollY: window.scrollY,
      innerHeight: window.innerHeight,
      chatShellPaddingTop: getComputedStyle(
        document.querySelector(".chat-shell")!,
      ).paddingTop,
      appPaddingBottom: getComputedStyle(document.querySelector(".app")!)
        .paddingBottom,
    };
  });

  expect(streamingDistanceFromBottom.distance).toBeLessThanOrEqual(4);

  await expect(page.locator(".bubble.ai").last()).toContainText("持续输出内容", {
    timeout: 10000,
  });
  await expect(page.locator("#stopBtn")).not.toHaveClass(/active/, {
    timeout: 60000,
  });

  const distanceFromBottom = await page.evaluate(
    () =>
      document.documentElement.scrollHeight -
      window.innerHeight -
      window.scrollY,
  );

  expect(distanceFromBottom).toBeLessThanOrEqual(4);
});

test("desktop chat keeps the conversation list in a separate scrollable column", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route("**/local-api/workspaces", (route) => route.fulfill({
    json: { items: Array.from({ length: 40 }, (_, index) => ({
      id: `space-${index}`, name: `工作空间 ${index + 1}`, description: "", learningGoal: "", archivedAt: null,
    })) },
  }));
  await page.route("**/local-api/conversation-list", (route) => route.fulfill({
    json: { items: Array.from({ length: 40 }, (_, index) => ({
      id: `chat-${index}`, title: `会话 ${index + 1}`, createdAt: index, updatedAt: index,
    })) },
  }));
  await page.goto("/");

  await expect(page.locator(".mobile-chat-bar")).toBeHidden();
  const workspaces = page.getByRole("navigation", { name: "工作空间", exact: true });
  const sidebar = page.getByRole("complementary").filter({ has: page.getByRole("heading", { name: "会话", exact: true }) });
  await expect(sidebar.getByRole("article")).toHaveCount(40);

  const rail = workspaces.locator("..");
  const railBounds = (await rail.boundingBox())!;
  const sidebarBounds = (await sidebar.boundingBox())!;
  const composerBounds = (await page.locator(".composer-wrap").boundingBox())!;
  expect(sidebarBounds.y).toBe(railBounds.y);
  expect(sidebarBounds.height).toBe(railBounds.height);
  expect(sidebarBounds.x).toBe(railBounds.x + railBounds.width);
  expect(composerBounds.x).toBe(sidebarBounds.x + sidebarBounds.width);
  const inputBounds = (await page.locator("#messageInput").boundingBox())!;
  expect(inputBounds.width).toBeGreaterThan(composerBounds.width / 2);

  const conversations = sidebar.locator(".conversation-list");
  await rail.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  expect(await rail.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await conversations.evaluate((element) => element.scrollTop)).toBe(0);
  expect(await sidebar.boundingBox()).toEqual(sidebarBounds);

  await conversations.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  expect(await conversations.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(sidebar.getByRole("searchbox", { name: "搜索会话" })).toBeInViewport();
  await expect(conversations.getByRole("article").last()).toBeInViewport();

  await page.setViewportSize({ width: 1120, height: 800 });
  await expect(sidebar).toBeInViewport();
  await expect(page.getByRole("complementary", { name: "空间概览" })).toHaveCount(0);
  await page.getByRole("button", { name: "查看空间概览" }).click();
  await expect(page.getByRole("dialog", { name: "空间概览" })).toBeVisible();
});

test("desktop columns resize independently and restore their widths after collapsing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");

  const workspaceDivider = page.getByRole("separator", { name: "调整工作空间列宽度" });
  const historyDivider = page.getByRole("separator", { name: "调整会话列宽度" });
  await expect(workspaceDivider).toBeVisible();
  await expect(historyDivider).toBeVisible();
  const initialWorkspaceWidth = Number(await workspaceDivider.getAttribute("aria-valuenow"));
  const initialHistoryWidth = Number(await historyDivider.getAttribute("aria-valuenow"));

  const workspaceEdge = (await workspaceDivider.boundingBox())!;
  const startX = workspaceEdge.x + workspaceEdge.width / 2;
  const startY = workspaceEdge.y + workspaceEdge.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 48, startY, { steps: 5 });
  await page.mouse.up();
  const workspaceWidth = initialWorkspaceWidth + 48;
  await expect(workspaceDivider).toHaveAttribute("aria-valuenow", String(workspaceWidth));
  await expect(historyDivider).toHaveAttribute("aria-valuenow", String(initialHistoryWidth));

  const historyEdge = (await historyDivider.boundingBox())!;
  const historyX = historyEdge.x + historyEdge.width / 2;
  await page.mouse.move(historyX, startY);
  await page.mouse.down();
  await page.mouse.move(historyX - 32, startY, { steps: 5 });
  await page.mouse.up();
  await historyDivider.press("ArrowRight");
  const historyWidth = initialHistoryWidth - 24;
  await expect(workspaceDivider).toHaveAttribute("aria-valuenow", String(workspaceWidth));
  await expect(historyDivider).toHaveAttribute("aria-valuenow", String(historyWidth));

  const composer = page.locator(".composer-wrap");
  const composerLeft = async () => (await composer.boundingBox())?.x;
  await expect.poll(composerLeft).toBe(workspaceWidth + historyWidth);
  await page.getByRole("button", { name: "折叠工作空间列" }).click();
  const workspaces = page.getByRole("navigation", { name: "工作空间", exact: true });
  const workspaceButton = workspaces.getByRole("button", { name: "切换到工作空间 测试工作空间" });
  await expect(workspaceButton).toBeVisible();
  await expect(workspaceButton.getByText("测试工作空间", { exact: true })).toBeHidden();
  const documents = page.getByRole("link", { name: "文档资料", exact: true });
  await expect(documents).toBeVisible();
  await expect(documents.locator("span").last()).toBeHidden();
  const compactWidth = (await workspaces.locator("..").boundingBox())!.width;
  expect(compactWidth).toBeLessThan(workspaceWidth);
  await expect.poll(composerLeft).toBe(compactWidth + historyWidth);
  await page.getByRole("button", { name: "折叠会话列" }).click();
  await expect(page.getByRole("searchbox", { name: "搜索会话" })).toBeHidden();
  await expect(historyDivider).toHaveCount(0);
  await expect.poll(composerLeft).toBe(compactWidth);

  await documents.click();
  await expect(page).toHaveURL(/\/documents$/);
  await page.getByRole("link", { name: "AI智能聊天", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.reload();
  await page.getByRole("button", { name: "展开会话列" }).click();
  await expect(historyDivider).toHaveAttribute("aria-valuenow", String(historyWidth));
  await page.getByRole("button", { name: "展开工作空间列" }).click();
  await expect(workspaceDivider).toHaveAttribute("aria-valuenow", String(workspaceWidth));
  await expect.poll(composerLeft).toBe(workspaceWidth + historyWidth);
});

test("点击侧边栏“新建”应该返回首页", async ({ page }) => {
  await mockChatCompletion(page);
  await installCleanTestStorage(page);
  await page.goto("/");

  await page.locator("#messageInput").fill("test");
  await page.click("#sendBtn");
  await expect(page).toHaveURL(/\/chat\//);

  await page.click(".sidebar-create-btn");

  await expect(page).toHaveURL(/\/$/);
});

test("clearing a saved conversation requires confirmation", async ({ page }) => {
  await mockChatCompletion(page);
  await installCleanTestStorage(page);
  await page.goto("/");
  await page.locator("#messageInput").fill("要保留的会话");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.locator(".bubble.ai")).toContainText("我是灵犀 AI 助手");

  const clear = page.getByRole("button", { name: "清空当前会话" });
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("聊天记录将被删除");
    await dialog.dismiss();
  });
  await clear.click();
  await expect(page).toHaveURL(/\/chat\//);
  await expect(page.getByText("要保留的会话", { exact: true }).last()).toBeVisible();

  page.once("dialog", (dialog) => dialog.accept());
  await clear.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(".conversation-card")).toHaveCount(0);
});

test("a tall composer leaves the last chat response visible at the bottom", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 550 });
  await mockChatCompletion(page);
  await installCleanTestStorage(page);
  await page.goto("/");
  const input = page.locator("#messageInput");
  await input.fill("聊天消息\n".repeat(26));
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const response = page.locator(".message-row").last();
  await expect(response).toContainText("我是灵犀 AI 助手");
  await input.fill("草稿内容\n".repeat(18));
  const composer = page.locator(".composer-wrap");
  await expect.poll(async () => (await composer.boundingBox())?.height).toBeGreaterThan(150);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(async () => {
    const responseBox = await response.boundingBox();
    const composerBox = await composer.boundingBox();
    return responseBox && composerBox ? composerBox.y - (responseBox.y + responseBox.height) : -Infinity;
  }).toBeGreaterThanOrEqual(0);
});
