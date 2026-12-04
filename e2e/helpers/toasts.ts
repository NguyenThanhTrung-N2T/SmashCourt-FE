// Toast của FE (`GlobalToastLayer`): vùng aria-label "Thông báo hệ thống", mỗi toast role="alert". Toast tự tắt sau vài giây nên
// kịch bản đếm số lần hiện (ví dụ "đúng một toast cho một thao tác", F20) bằng bộ ghi cài trước khi trang chạy.
import { expect, type Locator, type Page } from "@playwright/test";

const REGION = '[aria-label="Thông báo hệ thống"]';

export function toasts(page: Page): Locator {
  return page.locator(`${REGION} [role="alert"]`);
}

/** Chờ một toast có chứa `text` hiện ra */
export async function expectToast(page: Page, text: string | RegExp, timeout = 15_000): Promise<void> {
  await expect(toasts(page).filter({ hasText: text }).first()).toBeVisible({ timeout });
}

/**
 * Ghi mọi toast hiện ra trên trang (kể cả đã tự tắt) từ lần tải sau trở đi; gọi trước `fullLoad`.
 * Đọc bằng `recordedToasts`. Danh sách giữ trong sessionStorage nên còn qua các lần chuyển trang phía client.
 */
export async function recordToasts(page: Page): Promise<void> {
  await page.addInitScript((region) => {
    const key = "__e2eToasts";
    const seen = new WeakSet<Element>();
    const push = (text: string) => {
      const list = JSON.parse(sessionStorage.getItem(key) ?? "[]") as string[];
      list.push(text);
      sessionStorage.setItem(key, JSON.stringify(list));
    };
    new MutationObserver(() => {
      document.querySelectorAll(`${region} [role="alert"]`).forEach((node) => {
        if (seen.has(node)) return;
        seen.add(node);
        push((node.textContent ?? "").trim());
      });
    }).observe(document, { childList: true, subtree: true });
  }, REGION);
}

export async function recordedToasts(page: Page): Promise<string[]> {
  return page.evaluate(() => JSON.parse(sessionStorage.getItem("__e2eToasts") ?? "[]") as string[]);
}

export async function clearRecordedToasts(page: Page): Promise<void> {
  await page.evaluate(() => sessionStorage.removeItem("__e2eToasts"));
}

/** Chờ tới khi bộ ghi (cài bằng `recordToasts`) đã thấy một toast chứa `text` — kể cả toast đã tự tắt */
export async function expectRecordedToast(page: Page, text: string, timeout = 15_000): Promise<void> {
  await expect
    .poll(async () => (await recordedToasts(page)).some((t) => t.includes(text)), { message: `toast "${text}"`, timeout })
    .toBe(true);
}
