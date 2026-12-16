// Project `cleanup` (teardown của `seed`): dọn dữ liệu của lượt. Đặt E2E_KEEP_DATA=1 để giữ lại khi gỡ lỗi.
// Chỉ dọn: npm run test:e2e -- --project=cleanup --no-deps
import { test as teardown } from "@playwright/test";
import { closeDb } from "../helpers/db";
import { cleanup } from "./cleanup";
import { env } from "./env";

teardown("Dọn dẹp: hủy đơn còn mở, khóa tài khoản và chi nhánh thử", async () => {
  teardown.skip(env.keepData, "E2E_KEEP_DATA=1: giữ dữ liệu");
  try {
    const summary = await cleanup();
    teardown.info().annotations.push({
      type: "dọn",
      description: `hủy ${summary.cancelled}, từ chối ${summary.rejected}, hoàn tất thanh toán ${summary.completed}${summary.skipped.length ? `; chưa xử lý: ${summary.skipped.join("; ")}` : ""}`,
    });
  } finally {
    await closeDb();
  }
});
