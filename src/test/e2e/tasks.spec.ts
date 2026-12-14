import { expect, test } from "@playwright/test";

test.use({ timezoneId: "UTC" });

test("the task deadline picker supports keyboard selection across months", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-01-31T12:00:00Z"));
  await page.route("**/local-api/auth/me", (route) => route.fulfill({
    json: { user: { id: "tester", username: "tester" } },
  }));
  await page.route("**/local-api/workspaces", (route) => route.fulfill({
    json: { items: [{ id: "tasks", name: "测试空间", description: "", learningGoal: "", archivedAt: null }] },
  }));
  await page.route("**/local-api/conversation-list", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/local-api/tasks", (route) => route.fulfill({ json: { items: [] } }));

  await page.goto("/tasks");
  const trigger = page.getByRole("button", { name: "选择截止时间", exact: true });
  const dialog = page.getByRole("dialog", { name: "选择截止时间" });
  const january = dialog.getByRole("button", { name: "2026年1月31日", exact: true });
  const february = dialog.getByRole("button", { name: "2026年2月1日", exact: true });
  await trigger.press("Enter");
  await expect(january).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(february).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(february).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();

  await trigger.press("Enter");
  await expect(january).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(february).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "确定", exact: true }).click();
  await expect(page.getByRole("button", { name: "截止时间 2026-02-01 18:00", exact: true })).toBeFocused();
});
