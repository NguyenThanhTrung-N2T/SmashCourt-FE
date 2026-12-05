// Bước có tên dễ hiểu + ảnh chụp màn hình sau bước (P6-73): reporter `reporters/html-report.ts` đặt ảnh ngay dưới tên bước.
// Mọi kịch bản viết theo bước bằng hàm này thay cho `test.step` trực tiếp.
import { test, type Page } from "@playwright/test";

export interface StepOptions {
  /** Các trang cần chụp (mặc định trang chính). Kịch bản hai người / hai tab truyền cả hai */
  pages?: Page[];
  /** Nhãn cho từng trang trong `pages`, ví dụ ["Quản lý A", "Chủ"] */
  labels?: string[];
  /** Bước chỉ gọi API / SQL: không chụp */
  screenshot?: boolean;
}

/**
 * Chờ trang vẽ xong trước khi chụp "Sau bước": khung xương / màn xác thực đang tải biến mất và các hiệu ứng có hạn
 * (hiện dần, trượt vào của toast / ngăn chi tiết) chạy xong; hiệu ứng lặp vô hạn (biểu tượng chờ) bỏ qua. Quá hạn thì vẫn chụp,
 * vì ảnh chỉ để người đọc báo cáo xem, không phải điều kiện của kịch bản
 */
async function settle(page: Page): Promise<void> {
  // Khung xương (`div`) và dòng "Đang xác thực..." của RoleGuard (`p`); biểu tượng chờ (`svg`, VD đồng hồ cát chờ duyệt) lặp mãi nên bỏ qua.
  // 10 giây: lượt đăng nhập đầu của khách, danh sách chi nhánh tải quá 5 giây (05/12)
  await page.locator("div.animate-pulse, p.animate-pulse").first().waitFor({ state: "hidden", timeout: 10_000 }).catch(() => undefined);
  await page
    .waitForFunction(
      () => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
      undefined,
      { timeout: 2_000 },
    )
    .catch(() => undefined);
}

// JPEG nén, chỉ khung nhìn: đủ đọc, nhẹ để nhúng thẳng vào báo cáo HTML
// Tên ảnh = "<Sau bước | Lúc hỏng> — <tên bước>[ · nhãn trang]": reporter dựa vào tên để biết ảnh thuộc bước nào
async function capture(pages: Page[], labels: string[] | undefined, prefix: string, title: string): Promise<void> {
  for (const [index, page] of pages.entries()) {
    if (page.isClosed()) continue;
    if (prefix === "Sau bước") await settle(page);
    const body = await page.screenshot({ type: "jpeg", quality: 60 }).catch(() => null);
    if (!body) continue;
    const label = labels?.[index] ?? (pages.length > 1 ? `trang ${index + 1}` : "");
    await test.info().attach(`${prefix} — ${title}${label ? ` · ${label}` : ""}`, { body, contentType: "image/jpeg" });
  }
}

export async function step<T>(page: Page, title: string, body: () => Promise<T>, options: StepOptions = {}): Promise<T> {
  const pages = options.pages ?? [page];
  return test.step(title, async () => {
    try {
      const result = await body();
      if (options.screenshot !== false) await capture(pages, options.labels, "Sau bước", title);
      return result;
    } catch (error) {
      await capture(pages, options.labels, "Lúc hỏng", title);
      throw error;
    }
  });
}
