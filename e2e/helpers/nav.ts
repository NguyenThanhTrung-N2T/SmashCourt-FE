// Điều hướng trong kịch bản (plan F17 Mục 1): access token chỉ ở bộ nhớ nên mỗi lần tải đầy đủ một trang FE gọi /api/auth/refresh
// một lần; BE giới hạn refresh 10 / phút / IP ⇒ tải đầy đủ cách nhau ≥ 6,5 s, còn lại chuyển trang phía client (không tải lại).
import { test, type Page } from "@playwright/test";

const FULL_LOAD_GAP_MS = 6_500;
let lastFullLoadAt = 0;

export interface FullLoadOptions {
  /** Kịch bản chờ bị đưa về trang đăng nhập (vào trang của vai trò khác): không tải lại */
  expectLeave?: boolean;
}

/** Tải đầy đủ một trang (lần đầu mở, F5), tự giãn nhịp để không chạm giới hạn refresh */
export async function fullLoad(page: Page, url: string, options: FullLoadOptions = {}): Promise<void> {
  const wait = lastFullLoadAt + FULL_LOAD_GAP_MS - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
  lastFullLoadAt = Date.now();
  await page.goto(url);
  await page.waitForLoadState("networkidle").catch(() => undefined);
  // Bị đẩy về trang đăng nhập ngoài ý muốn (FE xóa phiên khi request refresh lỗi mạng, xem helpers/actors.ts): tải lại đúng một lần
  const target = new URL(url, page.url()).pathname;
  if (!options.expectLeave && !target.startsWith("/auth") && new URL(page.url()).pathname.startsWith("/auth/login")) {
    test.info().annotations.push({ type: "tải lại do mất phiên", description: `${target}: FE đưa về trang đăng nhập, tải lại một lần` });
    await page.waitForTimeout(FULL_LOAD_GAP_MS);
    lastFullLoadAt = Date.now();
    await page.goto(url);
    await page.waitForLoadState("networkidle").catch(() => undefined);
  }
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
