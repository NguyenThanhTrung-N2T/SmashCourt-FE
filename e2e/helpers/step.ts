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

// JPEG nén, chỉ khung nhìn: đủ đọc, nhẹ để nhúng thẳng vào báo cáo HTML
// Tên ảnh = "<Sau bước | Lúc hỏng> — <tên bước>[ · nhãn trang]": reporter dựa vào tên để biết ảnh thuộc bước nào
async function capture(pages: Page[], labels: string[] | undefined, prefix: string, title: string): Promise<void> {
  for (const [index, page] of pages.entries()) {
    if (page.isClosed()) continue;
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
