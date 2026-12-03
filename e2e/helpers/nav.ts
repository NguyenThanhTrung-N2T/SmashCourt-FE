// Điều hướng trong kịch bản (plan F17 Mục 1): access token chỉ ở bộ nhớ nên mỗi lần tải đầy đủ một trang FE gọi /api/auth/refresh
// một lần; BE giới hạn refresh 10 / phút / IP ⇒ tải đầy đủ cách nhau ≥ 6,5 s, còn lại chuyển trang phía client (không tải lại).
import type { Page } from "@playwright/test";

const FULL_LOAD_GAP_MS = 6_500;
let lastFullLoadAt = 0;

/** Tải đầy đủ một trang (lần đầu mở, F5), tự giãn nhịp để không chạm giới hạn refresh */
export async function fullLoad(page: Page, url: string): Promise<void> {
  const wait = lastFullLoadAt + FULL_LOAD_GAP_MS - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
  lastFullLoadAt = Date.now();
  await page.goto(url);
  await page.waitForLoadState("networkidle").catch(() => undefined);
}

/** Tải lại trang hiện tại (F5), cùng giãn nhịp với fullLoad */
export async function reload(page: Page): Promise<void> {
  await fullLoad(page, page.url());
}

/**
 * Chuyển trang phía client bằng router của Next (không gọi refresh). Trang chưa có router (chưa tải lần nào) thì tải đầy đủ.
 * `url` là đường dẫn trong FE, ví dụ "/manager/pending-approvals".
 */
export async function goTo(page: Page, url: string): Promise<void> {
  const pushed = await page
    .evaluate((target) => {
      const router = (window as unknown as { next?: { router?: { push: (href: string) => void } } }).next?.router;
      if (!router) return false;
      router.push(target);
      return true;
    }, url)
    .catch(() => false);
  if (!pushed) {
    await fullLoad(page, url);
    return;
  }
  const path = url.split("?")[0];
  await page.waitForURL((current) => current.pathname === path);
  await page.waitForLoadState("networkidle").catch(() => undefined);
}
