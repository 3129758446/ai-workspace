import { expect, test } from "@playwright/test";
import type { Workspace } from "../../api/workspaces";

const user = { id: "tester", username: "tester" };
const first = { id: "first", name: "学习资料", description: "", learningGoal: "", archivedAt: null };
const second = { id: "second", name: "项目资料", description: "", learningGoal: "", archivedAt: null };
const document = { id: "guide", name: "教程.md", size: 12, type: "text/markdown", createdAt: 1 };

test("logs in, references a library file, switches workspaces, and logs out", async ({ page }) => {
  let login = false;
  let files: (typeof document)[] = [];
  const artifacts = [{ id: "sample-artifact", title: "学习提纲" }];
  await page.route("**/local-api/auth/me", (route) =>
    login ? route.fulfill({ json: { user } }) : route.fulfill({ status: 401 }));
  await page.route("**/local-api/auth/login", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ username: "tester", password: "password" });
    login = true;
    await route.fulfill({ json: { user } });
  });
  await page.route("**/local-api/auth/logout", (route) => {
    login = false;
    return route.fulfill({ status: 204 });
  });
  await page.route("**/local-api/workspaces", (route) => route.fulfill({ json: { items: [first, second] } }));
  await page.route("**/local-api/conversation-list", (route) => {
    const scope = route.request().headers()["x-workspace-id"];
    expect(["first", "second"]).toContain(scope);
    return route.fulfill({ json: { items: [] } });
  });
  await page.route("**/local-api/conversations/*", (route) =>
    route.fulfill({ status: route.request().method() === "GET" ? 404 : 204 }));
  await page.route("**/local-api/chat/models", (route) => route.fulfill({
    json: {
      items: [{ id: "demo", label: "测试模型", group: "测试", supportsImages: false }],
      defaults: { text: "demo", image: null },
    },
  }));
  await page.route("**/local-api/workspace-documents", (route) => {
    const scope = route.request().headers()["x-workspace-id"];
    if (route.request().method() === "POST") {
      expect(scope).toBe("first");
      expect(route.request().postDataJSON().files[0]).toMatchObject({
        name: "教程.md", text: "# 教程",
      });
      files = [document];
      return route.fulfill({ status: 201, json: { items: files } });
    }
    return route.fulfill({ json: { items: scope === "first" ? files : [] } });
  });
  await page.route("**/local-api/workspace-documents/guide", (route) => {
    expect(route.request().headers()["x-workspace-id"]).toBe("first");
    return route.fulfill({ json: { ...document, text: "# 教程" } });
  });
  await page.route("**/local-api/workspaces/*/contents?kind=note", (route) => {
    const scope = route.request().headers()["x-workspace-id"];
    return route.fulfill({ json: { items: scope === "first" ? [{ id: "note-guide", title: "学习笔记" }] : [] } });
  });
  await page.route("**/local-api/workspaces/*/contents?kind=artifact", (route) => {
    const scope = route.request().headers()["x-workspace-id"];
    return route.fulfill({ json: { items: scope === "first" ? artifacts : [] } });
  });
  await page.route("**/local-api/workspaces/first/contents", (route) => {
    expect(route.request().method()).toBe("POST");
    const content = { id: "new-artifact", title: String(route.request().postDataJSON().title), kind: "artifact" };
    artifacts.unshift(content);
    return route.fulfill({ status: 201, json: { content } });
  });
  await page.route("**/local-api/tasks", (route) => route.fulfill({ json: { items: [] } }));
  const completionModes: string[] = [];
  await page.route("**/local-api/chat/completions", (route) => {
    expect(route.request().headers()["x-workspace-id"]).toBe("first");
    const request = route.request().postDataJSON();
    expect(request.workspaceId).toBe("first");
    completionModes.push(request.contextMode);
    if (request.contextMode === "selected") {
      expect(request.documentIds).toEqual(["guide"]);
      expect(request.noteIds).toEqual(["note-guide"]);
    } else {
      expect(request).not.toHaveProperty("documentIds");
      expect(request).not.toHaveProperty("noteIds");
    }
    return route.fulfill({
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify({ choices: [{ delta: { content: `总结完成 ${completionModes.length}` } }] })}\n\ndata: [DONE]\n\n`,
    });
  });

  await page.goto("/");
  await page.getByLabel("用户名").fill("tester");
  const password = page.getByLabel("密码", { exact: true });
  await password.fill("password");
  await expect(password).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "显示密码" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await expect(password).toHaveValue("password");
  await page.getByRole("button", { name: "隐藏密码" }).press("Enter");
  await expect(password).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("link", { name: "文档资料" }).click();
  await expect(page.getByText("暂无文档。", { exact: true })).toBeVisible();
  await page.getByLabel("选择文档", { exact: true }).evaluate((input: HTMLInputElement, { name, type }) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["# 教程"], name, { type }));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, { name: document.name, type: document.type });
  await page.getByRole("link", { name: "预览 教程.md" }).click();
  await expect(page.getByText("# 教程", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "智能聊天" }).click();
  const resources = page.getByRole("complementary", { name: "空间概览" });
  await expect(resources.getByRole("link", { name: "教程.md" })).toBeVisible();
  await expect(resources.getByRole("link", { name: "学习提纲" })).toBeVisible();
  await page.getByRole("button", { name: "空间资料", exact: true }).click();
  await page.getByRole("checkbox", { name: "教程.md" }).check();
  await page.getByRole("checkbox", { name: "学习笔记" }).check();
  await page.getByRole("button", { name: "完成" }).click();
  const mode = page.getByRole("combobox", { name: "本轮资料模式" });
  await expect(mode).toHaveText("指定资料");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByText("总结完成 1")).toBeVisible();
  await expect(mode).toHaveText("自动检索");
  for (const [index, label] of ["关闭引用", "自动检索"].entries()) {
    await mode.click();
    await page.getByRole("option", { name: label, exact: true }).click();
    await page.getByPlaceholder("有什么问题尽管问我").fill(`继续总结 ${label}`);
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await expect(page.getByText(`总结完成 ${index + 2}`)).toBeVisible();
  }
  expect(completionModes).toEqual(["selected", "off", "auto"]);

  await page.getByRole("button", { name: "保存为成果", exact: true }).last().click();
  await page.getByLabel("保存标题").fill("本轮总结");
  await page.getByRole("button", { name: "确认保存" }).click();
  await expect(resources.getByRole("link", { name: "本轮总结" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(resources).toHaveCount(0);
  await page.getByRole("button", { name: "查看空间概览" }).click();
  const drawer = page.getByRole("dialog", { name: "空间概览" });
  await expect(drawer.getByRole("link", { name: "本轮总结" })).toBeVisible();
  await drawer.getByRole("button", { name: "关闭" }).click();
  await expect(drawer).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByRole("searchbox", { name: "搜索工作台" }).fill("教程");
  await page.getByRole("button", { name: "切换到工作空间 项目资料", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("searchbox", { name: "搜索工作台" })).toHaveValue("");
  await expect(resources.getByRole("link", { name: "本轮总结" })).toHaveCount(0);
  await page.getByRole("button", { name: "空间资料", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "教程.md" })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "学习笔记" })).toHaveCount(0);
  await expect(page.getByText("当前工作空间还没有资料。")).toBeVisible();
  await page.getByRole("button", { name: "完成" }).click();

  await page.getByRole("button", { name: "管理工作空间，当前 项目资料" }).click();
  const logout = page.getByRole("button", { name: "退出登录" });
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("确定退出登录");
    await dialog.dismiss();
  });
  await logout.click();
  expect(login).toBe(true);
  await expect(logout).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await logout.click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "登录工作台" })).toBeVisible();
});

test("redirects to the login URL and replaces the active chat when signing out", async ({ page }) => {
  let signedIn = false;
  const conversation = { id: "route-test", title: "会话路由验证", createdAt: 1, updatedAt: 1 };
  const chatPath = `/chat/${conversation.id}?view=latest#response`;
  await page.route("**/local-api/auth/me", (route) => signedIn ?
    route.fulfill({ json: { user } }) : route.fulfill({ status: 401 }));
  await page.route("**/local-api/auth/login", (route) => {
    signedIn = true;
    return route.fulfill({ json: { user } });
  });
  await page.route("**/local-api/auth/logout", (route) => {
    signedIn = false;
    return route.fulfill({ status: 204 });
  });
  await page.route("**/local-api/workspaces", (route) => route.fulfill({ json: { items: [first] } }));
  await page.route("**/local-api/conversation-list", (route) => route.fulfill({ json: { items: [conversation] } }));
  await page.route(`**/local-api/conversations/${conversation.id}`, (route) => route.fulfill({ json: {
    conversation: { ...conversation, draftInput: "", messages: [], chatHistory: [] },
  } }));
  await page.route("**/local-api/chat/models", (route) => route.fulfill({ json: { items: [], defaults: { text: null, image: null } } }));
  await page.route("**/local-api/workspace-documents", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/local-api/workspaces/*/contents?kind=artifact", (route) => route.fulfill({ json: { items: [] } }));

  const signIn = async () => {
    await page.getByLabel("用户名").fill(user.username);
    await page.getByLabel("密码", { exact: true }).fill("password");
    await page.getByRole("button", { name: "登录", exact: true }).click();
  };

  await page.goto(chatPath);
  await expect(page).toHaveURL(/\/login$/);
  await signIn();
  await expect(page).toHaveURL((url) => url.pathname + url.search + url.hash === chatPath);
  await page.getByRole("button", { name: "管理工作空间，当前 学习资料" }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "登录工作台" })).toBeVisible();
  await expect(page.getByRole("button", { name: "管理工作空间，当前 学习资料" })).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole("heading", { name: "登录工作台" })).toBeVisible();
  await signIn();
  await expect(page).toHaveURL((url) => url.pathname === "/" && !url.search && !url.hash);
});

test("registers and manages a space through its archive and restore cycle", async ({ page }) => {
  let space: Workspace | undefined;
  await page.route("**/local-api/workspace-documents", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/local-api/workspaces/*/contents?kind=artifact", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/local-api/auth/me", (route) => route.fulfill({ status: 401 }));
  await page.route("**/local-api/auth/register", (route) => {
    expect(route.request().postDataJSON()).toEqual({ username: "tester", password: "password" });
    return route.fulfill({ status: 201, json: { user } });
  });
  await page.route("**/local-api/workspaces", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { items: [] } });
    space = { ...first, ...route.request().postDataJSON() };
    return route.fulfill({ status: 201, json: { workspace: space } });
  });
  await page.route("**/local-api/workspaces/first", (route) => {
    if (!space) throw new Error("Expected the test workspace to exist");
    const { archived, ...fields } = route.request().postDataJSON() as Partial<Workspace> & { archived?: boolean };
    const archivedAt = archived === undefined ? space.archivedAt : archived ? "2026-01-01T00:00:00Z" : null;
    space = { ...space, ...fields, archivedAt };
    return route.fulfill({ json: { workspace: space } });
  });
  await page.route("**/local-api/conversation-list", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/local-api/chat/models", (route) => route.fulfill({ json: { items: [], defaults: { text: null, image: null } } }));

  await page.goto("/");
  await page.getByRole("button", { name: "显示密码" }).click();
  await page.getByRole("button", { name: "创建账号" }).click();
  await page.getByLabel("用户名").fill("tester");
  const password = page.getByLabel("密码", { exact: true });
  await expect(password).toHaveAttribute("type", "password");
  await password.fill("password");
  await page.getByRole("button", { name: "显示密码" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "注册", exact: true }).click();
  await page.getByLabel("名称", { exact: true }).fill("读书");
  await page.getByRole("textbox", { name: "学习目标", exact: true }).fill("整理章节笔记");
  await page.getByRole("button", { name: "创建空间" }).click();
  await page.getByRole("button", { name: "管理工作空间，当前 读书" }).click();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "学习目标", exact: true })).toHaveValue("整理章节笔记");
  await page.getByLabel("名称", { exact: true }).fill("读书笔记");
  await page.getByRole("button", { name: "保存更改" }).click();
  await expect(page.getByRole("button", { name: "读书笔记", exact: true })).toBeVisible();
  const archive = page.getByRole("button", { name: "归档", exact: true });
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("读书");
    await dialog.dismiss();
  });
  await archive.click();
  await expect(archive).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await archive.click();
  await expect(page.getByText("已归档", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "恢复", exact: true }).click();
  await expect(page.getByRole("button", { name: "管理工作空间，当前 读书笔记" })).toBeVisible();
});

test("changes the account password from workspace settings", async ({ page }) => {
  await page.route("**/local-api/auth/me", (route) => route.fulfill({ json: { user } }));
  await page.route("**/local-api/workspaces", (route) => route.fulfill({ json: { items: [] } }));
  let requests = 0;
  let endpointAvailable = false;
  await page.route("**/local-api/auth/password", (route) => {
    requests++;
    expect(route.request().method()).toBe("PATCH");
    const { currentPassword, newPassword } = route.request().postDataJSON();
    expect(newPassword).toBe("new-passphrase");
    if (currentPassword !== "old-passphrase") return route.fulfill({ status: 403, json: { error: "当前密码错误。" } });
    return endpointAvailable ? route.fulfill({ status: 204 }) :
      route.fulfill({ status: 404, json: { error: "Not Found" } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "修改密码", exact: true }).click();
  await page.getByLabel("当前密码", { exact: true }).fill("wrong-passphrase");
  const newPassword = page.getByLabel("新密码", { exact: true });
  const confirmation = page.getByLabel("确认新密码", { exact: true });
  await newPassword.fill("short");
  await newPassword.blur();
  await expect(page.getByText("新密码长度须为 8–128 个字符。", { exact: true })).toBeVisible();
  await newPassword.fill("wrong-passphrase");
  await newPassword.blur();
  await expect(page.getByText("新密码须与当前密码不同。", { exact: true })).toBeVisible();
  await newPassword.fill("new-passphrase");
  await confirmation.fill("different-passphrase");
  await expect(newPassword).toHaveAttribute("type", "password");
  await expect(confirmation).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "显示新密码", exact: true }).click();
  await expect(newPassword).toHaveAttribute("type", "text");
  await expect(newPassword).toHaveValue("new-passphrase");
  await expect(confirmation).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "显示确认新密码", exact: true }).click();
  await expect(confirmation).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "隐藏新密码", exact: true }).click();
  await expect(newPassword).toHaveAttribute("type", "password");
  await expect(confirmation).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "隐藏确认新密码", exact: true }).click();
  await expect(confirmation).toHaveAttribute("type", "password");
  const save = page.getByRole("button", { name: "保存新密码" });
  await save.click();
  await expect(page.getByRole("alert")).toContainText("两次输入的新密码不一致");
  expect(requests).toBe(0);
  await confirmation.fill("new-passphrase");
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("确定修改密码");
    await dialog.dismiss();
  });
  await save.click();
  expect(requests).toBe(0);
  await expect(newPassword).toHaveValue("new-passphrase");
  page.once("dialog", (dialog) => dialog.accept());
  await save.click();
  await expect(page.getByRole("alert")).toContainText("当前密码错误");
  await page.getByLabel("当前密码", { exact: true }).fill("old-passphrase");
  page.once("dialog", (dialog) => dialog.accept());
  await save.click();
  await expect(page.getByRole("alert")).toContainText("修改密码接口不可用");
  endpointAvailable = true;
  page.once("dialog", (dialog) => dialog.accept());
  await save.click();
  await expect(page.getByRole("status")).toContainText("密码已修改");
  await expect(page.getByLabel("当前密码", { exact: true })).toHaveCount(0);
});

test("can log in with a Unicode password beyond 128 UTF-16 code units", async ({ page }) => {
  const password = "🔑".repeat(80);
  await page.route("**/local-api/auth/me", (route) => route.fulfill({ status: 401 }));
  await page.route("**/local-api/auth/login", (route) => {
    expect(route.request().postDataJSON()).toEqual({ username: user.username, password });
    return route.fulfill({ json: { user } });
  });
  await page.route("**/local-api/workspaces", (route) => route.fulfill({ json: { items: [] } }));

  await page.goto("/");
  await page.getByLabel("用户名").fill(user.username);
  const field = page.getByLabel("密码", { exact: true });
  await field.fill(password);
  await expect(field).toHaveValue(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("button", { name: "修改密码", exact: true })).toBeVisible();
});

test("an old workspace request does not log out the browser while its password changes", async ({ page }) => {
  let activeSession = true;
  let passwordUpdating = false;
  await page.route("**/local-api/auth/me", (route) => activeSession && !passwordUpdating ?
    route.fulfill({ json: { user } }) : route.fulfill({ status: 401 }));
  await page.route("**/local-api/workspaces", (route) => route.fulfill({ json: { items: [first] } }));
  await page.route("**/local-api/conversation-list", (route) => route.fulfill({ json: { items: [] } }));
  let releaseTasks!: () => void;
  const tasksReady = new Promise<void>((resolve) => { releaseTasks = resolve; });
  await page.route("**/local-api/tasks", async (route) => {
    await tasksReady;
    await route.fulfill({ status: 401 });
  });
  let releasePassword!: () => void;
  const passwordReady = new Promise<void>((resolve) => { releasePassword = resolve; });
  await page.route("**/local-api/auth/password", async (route) => {
    passwordUpdating = true;
    await passwordReady;
    passwordUpdating = false;
    await route.fulfill({ status: 204 });
  });
  await page.goto("/tasks");
  await page.getByRole("button", { name: "管理工作空间，当前 学习资料" }).click();
  await page.getByRole("button", { name: "修改密码", exact: true }).click();
  await page.getByLabel("当前密码", { exact: true }).fill("old-passphrase");
  await page.getByLabel("新密码", { exact: true }).fill("new-passphrase");
  await page.getByLabel("确认新密码", { exact: true }).fill("new-passphrase");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "保存新密码" }).click();
  await expect.poll(() => passwordUpdating).toBe(true);
  releaseTasks();
  try {
    await expect(page.getByText("任务列表读取失败。")).toBeVisible({ timeout: 3000 });
  } finally {
    releasePassword();
  }
  await expect(page.getByRole("status").filter({ hasText: "密码已修改" })).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();

  activeSession = false;
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "登录工作台" })).toBeVisible();
});
