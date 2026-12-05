// Project `auth`: đăng nhập từng vai trò qua giao diện FE Vercel một lần, lưu storageState `e2e/.auth/<vai-trò>.json` (plan F17 Mục 1).
// BE giới hạn đăng nhập 5 / phút / IP ⇒ hai lần đăng nhập cách nhau 13 giây; gặp 429 thì chờ hết phút rồi thử lại một lần.
import { test as setup, expect, type Browser, type Page, type Request } from "@playwright/test";
import { step } from "../helpers/step";
import { authFile, CUSTOMER_ALIASES, env, loadRun, STAFF_ALIASES, type Alias } from "./env";

const LOGIN_GAP_MS = 13_000;

const NETWORK_RETRIES = 3;

/**
 * Bấm "ĐĂNG NHẬP" và trả HTTP status của POST /api/auth/login. Request lỗi ở tầng mạng (FE báo "Failed to fetch", lượt 04/12:
 * Wi-Fi rớt từng đợt ngắn) không có response, nên bắt cả sự kiện `requestfailed` và bấm lại; request đó chưa tới BE nên không tính vào
 * giới hạn đăng nhập.
 */
async function submitLogin(page: Page, alias: Alias): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    const isLogin = (r: Request) => r.url().includes("/api/auth/login") && r.method() === "POST";
    const outcome = Promise.race([
      page
        .waitForResponse((r) => isLogin(r.request()), { timeout: 45_000 })
        .then((r) => r.status())
        .catch(() => null),
      page
        .waitForEvent("requestfailed", { predicate: isLogin, timeout: 45_000 })
        .then((r) => r.failure()?.errorText ?? "lỗi mạng")
        .catch(() => null),
    ]);
    await page.getByRole("button", { name: "ĐĂNG NHẬP" }).click();
    const result = await outcome;
    if (result === null) throw new Error(`E2E: bấm đăng nhập ${alias} mà 45 giây không có request login`);
    if (typeof result === "number") return result;
    if (attempt >= NETWORK_RETRIES) throw new Error(`E2E: đăng nhập ${alias} lỗi mạng ${attempt} lần liên tiếp (${result})`);
    setup.info().annotations.push({ type: "đăng nhập lại do lỗi mạng", description: `${alias}: ${result}` });
    await page.waitForTimeout(5_000);
  }
}

async function login(browser: Browser, alias: Alias, email: string, password: string): Promise<boolean> {
  const context = await browser.newContext({ baseURL: env.baseUrl, locale: "vi-VN", timezoneId: "Asia/Ho_Chi_Minh", viewport: { width: 1366, height: 768 } });
  const page = await context.newPage();
  try {
    return await step(page, `Đăng nhập ${alias}`, async () => {
      await page.goto("/auth/login");
      // Bấm khi trang chưa hydrate xong thì form không gửi request (mạng chậm, lượt 04/12): chờ tải xong rồi mới điền
      await page.waitForLoadState("networkidle").catch(() => undefined);
      await page.locator('input[type="email"]').fill(email);
      await page.locator('input[autocomplete="current-password"]').fill(password);
      await page.locator("#keep-logged-in").check();
      const status = await submitLogin(page, alias);
      if (status === 429) return false;
      expect(status, `đăng nhập ${alias}`).toBe(200);
      // Đăng nhập xong FE về "/" (trang trống) rồi mới chuyển tiếp theo vai trò (khách ⇒ /bookings/new, chủ ⇒ /owner…):
      // chờ tới trang đích để ảnh của bước có nội dung
      await page.waitForURL((url) => !url.pathname.startsWith("/auth") && url.pathname !== "/", { timeout: 60_000 });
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
