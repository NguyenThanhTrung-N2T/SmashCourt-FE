// Fixture `actor(alias)`: mở trình duyệt đã đăng nhập sẵn của một vai trò (storageState từ auth.setup.ts).
// BE xoay refresh token mỗi lần refresh nên sau test phải GHI LẠI storageState, nếu không test sau dùng token đã bị thu hồi và bị đăng xuất.
// Mỗi context quay video + trace; chỉ giữ (và đính vào báo cáo) khi test hỏng, test đạt thì xóa cho nhẹ ổ đĩa (P6-73).
//
// Mạng chập chờn (lượt 04/12: request refresh tới ngrok lỗi `ERR_SOCKET_NOT_CONNECTED`): FE coi mọi lỗi refresh là hết phiên và xóa
// thông tin người dùng đã đăng nhập (`localStorage["auth.persistedUser"]`) dù refresh token chưa tới BE nên vẫn còn hiệu lực. Để một lần
// rớt mạng không làm hỏng dây chuyền mọi test sau của vai trò đó: khi mở context, trang của FE được nạp lại thông tin người dùng nếu thiếu;
// khi ghi lại storageState thì giữ thông tin đó. `fullLoad` tải lại một lần khi bị đẩy về trang đăng nhập (ghi chú vào báo cáo).
import { readFileSync, writeFileSync } from "node:fs";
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
  user: string | null;
}

const KEEP_ARTIFACTS_ON_PASS = process.env.E2E_KEEP_ARTIFACTS === "1";
const USER_KEY = "auth.persistedUser";
const FE_ORIGIN = new URL(env.baseUrl).origin;

type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

function persistedUser(state: StorageState): string | null {
  return state.origins.find((o) => o.origin === FE_ORIGIN)?.localStorage.find((item) => item.name === USER_KEY)?.value ?? null;
}

/** Ghi storageState của vai trò, giữ thông tin người dùng đã đăng nhập nếu FE vừa xóa do lỗi mạng */
async function saveState(context: BrowserContext, alias: Alias, user: string | null): Promise<void> {
  const state = await context.storageState();
  if (user && !persistedUser(state)) {
    const origin = state.origins.find((o) => o.origin === FE_ORIGIN);
    if (origin) origin.localStorage.push({ name: USER_KEY, value: user });
    else state.origins.push({ origin: FE_ORIGIN, localStorage: [{ name: USER_KEY, value: user }] });
  }
  writeFileSync(authFile(alias), JSON.stringify(state, null, 2), "utf8");
}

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
      const user = persistedUser(JSON.parse(readFileSync(authFile(alias), "utf8")) as StorageState);
      if (user) {
        await context.addInitScript(
          ([origin, key, value]) => {
            if (location.origin === origin && !localStorage.getItem(key)) localStorage.setItem(key, value);
          },
          [FE_ORIGIN, USER_KEY, user] as const,
        );
      }
      await context.tracing.start({ screenshots: true, snapshots: true, title: alias });
      opened.push({ alias, context, user });
      return context.newPage();
    });

    const failed = testInfo.status !== testInfo.expectedStatus;
    const keep = failed || KEEP_ARTIFACTS_ON_PASS;
    for (const { alias, context, user } of opened) {
      await saveState(context, alias, user);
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
