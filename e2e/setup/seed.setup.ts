// Project `seed`: dựng dữ liệu của lượt (seed.ts); project `cleanup` là teardown của nó nên chạy sau cùng.
// Chỉ dựng: npm run test:e2e -- --project=seed --no-deps
import { test as setup, expect } from "@playwright/test";
import { closeDb, query } from "../helpers/db";
import { seed } from "./seed";

setup("Chuẩn bị: dựng dữ liệu thử", async () => {
  try {
    const run = await seed();
    // Kiểm nhanh bằng SQL: đủ sân, phân công, hạng, lịch sử (plan F17 T2)
    const [counts] = await query<{ courts: string; assignments: string; silver: string; no_show: string; expired: string }>(
      `select (select count(*) from courts where branch_id = any($1) and status = 'AVAILABLE') as courts,
              (select count(*) from user_branches where branch_id = any($1) and is_active) as assignments,
              (select count(*) from customer_loyalty cl join loyalty_tiers t on t.id = cl.tier_id where cl.user_id = $2 and t.min_points > 0) as silver,
              (select count(*) from bookings where customer_id = any($3) and status = 'NO_SHOW') as no_show,
              (select count(*) from bookings where customer_id = $4 and cancel_reason = 'PAYMENT_EXPIRED') as expired`,
      [
        [run.branches.A.id, run.branches.B.id],
        run.users["CUS-SLV"].id,
        [run.users["CUS-REVIEW"].id, run.users["CUS-NOSHOW"].id],
        run.users["CUS-EXPIRY"].id,
      ],
    );
    expect(counts).toEqual({ courts: "14", assignments: "3", silver: "1", no_show: "3", expired: "5" });
  } finally {
    await closeDb();
  }
});
