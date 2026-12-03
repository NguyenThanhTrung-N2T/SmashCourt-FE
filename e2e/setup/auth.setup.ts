// Project `auth`: đăng nhập từng vai trò qua giao diện FE Vercel một lần, lưu storageState `e2e/.auth/<vai-trò>.json` (plan F17 Mục 1).
// BE giới hạn đăng nhập 5 / phút / IP ⇒ hai lần đăng nhập cách nhau 13 giây; gặp 429 thì chờ hết phút rồi thử lại một lần.
import { test as setup, expect, type Browser } from "@playwright/test";
import { step } from "../helpers/step";
import { authFile, CUSTOMER_ALIASES, env, loadRun, STAFF_ALIASES, type Alias } from "./env";

const LOGIN_GAP_MS = 13_000;

async function login(browser: Browser, alias: Alias, email: string, password: string): Promise<boolean> {
  const context = await browser.newContext({ baseURL: env.baseUrl, locale: "vi-VN", timezoneId: "Asia/Ho_Chi_Minh", viewport: { width: 1366, height: 768 } });
  const page = await context.newPage();
  try {
    return await step(page, `Đăng nhập ${alias}`, async () => {
      await page.goto("/auth/login");
      await page.locator('input[type="email"]').fill(email);
      await page.locator('input[autocomplete="current-password"]').fill(password);
      await page.locator("#keep-logged-in").check();
      const response = page.waitForResponse((r) => r.url().includes("/api/auth/login") && r.request().method() === "POST");
      await page.getByRole("button", { name: "ĐĂNG NHẬP" }).click();
      const status = (await response).status();
      if (status === 429) return false;
      expect(status, `đăng nhập ${alias}`).toBe(200);
      await page.waitForURL((url) => !url.pathname.startsWith("/auth"), { timeout: 30_000 });
      await context.storageState({ path: authFile(alias) });
      return true;
    });
  } finally {
    await context.close();
  }
}

setup("Chuẩn bị: đăng nhập các vai trò", async ({ browser }) => {
  const run = loadRun();
  const aliases: Alias[] = [...STAFF_ALIASES, ...CUSTOMER_ALIASES];
  setup.setTimeout(aliases.length * (LOGIN_GAP_MS + 30_000) + 120_000);
  for (const [index, alias] of aliases.entries()) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, LOGIN_GAP_MS));
    if (!(await login(browser, alias, run.users[alias].email, run.password))) {
      await new Promise((resolve) => setTimeout(resolve, 61_000));
      expect(await login(browser, alias, run.users[alias].email, run.password), `đăng nhập ${alias} sau khi chờ giới hạn`).toBe(true);
    }
  }
});
