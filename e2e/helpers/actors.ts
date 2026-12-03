// Fixture `actor(alias)`: mở trình duyệt đã đăng nhập sẵn của một vai trò (storageState từ auth.setup.ts).
// BE xoay refresh token mỗi lần refresh nên sau test phải GHI LẠI storageState, nếu không test sau dùng token đã bị thu hồi và bị đăng xuất.
// Mỗi context quay video + trace; chỉ giữ (và đính vào báo cáo) khi test hỏng, test đạt thì xóa cho nhẹ ổ đĩa (P6-73).
import { rm } from "node:fs/promises";
import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { authFile, env, type Alias } from "../setup/env";

export interface ActorOptions {
  /** Múi giờ máy của trình duyệt (E2E-24 dùng múi khác giờ VN) */
  timezoneId?: string;
}

/** Mở trang mới cho vai trò; gọi lại cùng vai trò thì mở thêm tab trong cùng phiên (E2E-12) */
export type ActorFactory = (alias: Alias, options?: ActorOptions) => Promise<Page>;

interface Opened {
  alias: Alias;
  context: BrowserContext;
}

const KEEP_ARTIFACTS_ON_PASS = process.env.E2E_KEEP_ARTIFACTS === "1";

export const test = base.extend<{ actor: ActorFactory }>({
  // Tham số thứ hai của fixture đặt tên `provide` (không phải `use`) để luật React Hooks của eslint không nhận nhầm
  actor: async ({ browser }, provide, testInfo) => {
    const opened: Opened[] = [];

    await provide(async (alias, options = {}) => {
      const existing = opened.find((o) => o.alias === alias);
      if (existing) return existing.context.newPage();
      const context = await browser.newContext({
        storageState: authFile(alias),
        baseURL: env.baseUrl,
        locale: "vi-VN",
        timezoneId: options.timezoneId ?? "Asia/Ho_Chi_Minh",
        viewport: { width: 1366, height: 768 },
        recordVideo: { dir: testInfo.outputPath(`video-${alias.toLowerCase()}`), size: { width: 1366, height: 768 } },
      });
      await context.tracing.start({ screenshots: true, snapshots: true, title: alias });
      opened.push({ alias, context });
      return context.newPage();
    });

    const failed = testInfo.status !== testInfo.expectedStatus;
    const keep = failed || KEEP_ARTIFACTS_ON_PASS;
    for (const { alias, context } of opened) {
      await context.storageState({ path: authFile(alias) });
      if (keep) {
        const tracePath = testInfo.outputPath(`trace-${alias.toLowerCase()}.zip`);
        await context.tracing.stop({ path: tracePath });
        await testInfo.attach(`Trace ${alias}`, { path: tracePath, contentType: "application/zip" });
      } else {
        await context.tracing.stop();
      }
      const pages = context.pages();
      await context.close();
      for (const [index, page] of pages.entries()) {
        const video = page.video();
        if (!video) continue;
        const videoPath = await video.path();
        if (keep) await testInfo.attach(`Video ${alias}${pages.length > 1 ? ` tab ${index + 1}` : ""}`, { path: videoPath, contentType: "video/webm" });
        else await rm(videoPath, { force: true });
      }
    }
  },
});

export { expect };
