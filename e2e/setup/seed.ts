// Dựng dữ liệu thử cho một lượt E2E (plan F17 Mục 2, P6-72) trên DB của bản deploy, trong MỘT transaction, chạy lại được nhiều lần.
// - Chi nhánh thử riêng CN-A, CN-B (BE chỉ cho một Quản lý / chi nhánh): 5 sân "Tiêu chuẩn" + 2 sân VIP, giờ mở 06:00–22:00
//   (khung giờ có giá của hệ thống chỉ từ 06:00 tới 22:00), hai dịch vụ bán tại quầy.
// - Nhân viên, Quản lý, chủ dùng lại (email cố định), đặt lại mật khẩu mỗi lượt; khách tạo MỚI mỗi lượt (lịch sử khách là đầu vào TADSS).
// - Lịch sử dựng sẵn (`history.ts`): CUS-REVIEW 2 lần không đến, CUS-NOSHOW 1 lần, CUS-EXPIRY 5 lần hết hạn thanh toán, các chân dung
//   CUS-P1…P9 và khách riêng của nhóm R (đều đã kết thúc, tạo trước lượt). CUS-STD, CUS-RACE, CUS-SLV, CUS-REFUND có lịch sử sạch.
// Không gọi BE: dữ liệu chỉ là dòng trong bảng, BE không giữ cache nên thấy ngay. Mật khẩu ngẫu nhiên chỉ ghi vào e2e/.auth/secret.json.
import { randomBytes, randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import type { PoolClient } from "pg";
import { transaction } from "../helpers/db";
import { roundVnd } from "../helpers/slots";
import { CUSTOMER_ALIASES, loadRun, saveRun, type Alias, type CustomerAlias, type RunBranch, type RunState, type RunUser, type StaffAlias } from "./env";
import { SEED_COURT_FEE, SEED_DEPOSIT_AMOUNT, SEED_HISTORY, type PastBooking } from "./history";

/** Cùng hệ số với `PasswordHelper.BcryptWorkFactor` của BE */
const BCRYPT_WORK_FACTOR = 11;
const VN_TZ = "Asia/Ho_Chi_Minh";

const STAFF: Record<StaffAlias, { email: string; fullName: string; role: "OWNER" | "BRANCH_MANAGER" | "STAFF" }> = {
  "OWNER-1": { email: "e2e-owner@smashcourt.test", fullName: "E2E Chủ hệ thống", role: "OWNER" },
  "MGR-A1": { email: "e2e-mgr-a1@smashcourt.test", fullName: "E2E Quản lý A", role: "BRANCH_MANAGER" },
  "MGR-B1": { email: "e2e-mgr-b1@smashcourt.test", fullName: "E2E Quản lý B", role: "BRANCH_MANAGER" },
  "STAFF-A1": { email: "e2e-staff-a1@smashcourt.test", fullName: "E2E Nhân viên A", role: "STAFF" },
};

const CUSTOMER_SUFFIX: Record<CustomerAlias, string> = {
  "CUS-STD": "std",
  "CUS-RACE": "race",
  "CUS-SLV": "slv",
  "CUS-REVIEW": "review",
  "CUS-EXPIRY": "expiry",
  "CUS-NOSHOW": "noshow",
  "CUS-REFUND": "refund",
  "CUS-P1": "p1",
  "CUS-P3": "p3",
  "CUS-P5": "p5",
  "CUS-P6": "p6",
  "CUS-P7": "p7",
  "CUS-P9": "p9",
  "CUS-R6": "r6",
  "CUS-R11": "r11",
  "CUS-R12": "r12",
};

/**
 * Thứ hạng thành viên (0 = thấp nhất, theo `min_points` tăng dần) của từng khách; khách không có trong bảng ở hạng thấp nhất.
 * BE ánh xạ thứ hạng 1, 2, 3 sang STANDARD, SILVER, GOLD khi gửi TADSS (`TadssDecisionRequestMapper`), nên GOLD là hạng thứ ba.
 */
const CUSTOMER_TIER_INDEX: Partial<Record<CustomerAlias, number>> = {
  "CUS-SLV": 1,
  "CUS-P5": 2,
};

const BRANCH_NAMES = { A: "SmashCourt E2E A", B: "SmashCourt E2E B" } as const;
const SERVICE_NAMES = ["Nước suối", "Ống cầu lông"];
const PROMOTION_CODE = "E2E-PCT";

/** Cùng quy tắc với `StringHelper.NormalizeVietnamese` của BE (cột full_name_normalized dùng để tìm kiếm) */
export function normalizeVietnamese(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/đ/g, "d")
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .normalize("NFC");
}

/** Mã lượt theo giờ VN, ví dụ 20261203-201530 (vào email khách) */
export function newRunId(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: VN_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}${get("month")}${get("day")}-${get("hour")}${get("minute")}${get("second")}`;
}

async function one<T>(client: PoolClient, sql: string, params: unknown[]): Promise<T> {
  const { rows } = await client.query(sql, params);
  if (rows.length !== 1) throw new Error(`E2E seed: mong một dòng, nhận ${rows.length}: ${sql.split("\n")[0]}`);
  return rows[0] as T;
}

async function courtTypeId(client: PoolClient, name: string): Promise<string> {
  return (await one<{ id: string }>(client, `select id from court_types where name = $1 and status = 'ACTIVE'`, [name])).id;
}

async function upsertBranch(client: PoolClient, name: string, standardTypeId: string, vipTypeId: string, serviceIds: string[]): Promise<RunBranch> {
  const existing = await client.query<{ id: string }>(`select id from branches where name = $1 order by created_at desc limit 1`, [name]);
  let id: string;
  if (existing.rows.length > 0) {
    id = existing.rows[0].id;
    await client.query(
      `update branches set status = 'ACTIVE', open_time = '06:00', close_time = '22:00', updated_at = now() where id = $1`,
      [id],
    );
  } else {
    id = (
      await one<{ id: string }>(
        client,
        `insert into branches (name, address, phone, open_time, close_time, status)
         values ($1, 'Chi nhánh thử E2E — không nhận khách', '0900000000', '06:00', '22:00', 'ACTIVE') returning id`,
        [name],
      )
    ).id;
  }

  for (const typeId of [standardTypeId, vipTypeId]) {
    await client.query(
      `insert into branch_court_types (branch_id, court_type_id, is_active) values ($1, $2, true)
       on conflict (branch_id, court_type_id) do update set is_active = true`,
      [id, typeId],
    );
  }

  const court = async (courtName: string, typeId: string) =>
    (
      await one<{ id: string }>(
        client,
        `insert into courts (branch_id, court_type_id, name, description, status) values ($1, $2, $3, 'Sân thử E2E', 'AVAILABLE')
         on conflict (branch_id, name) do update set court_type_id = excluded.court_type_id, status = 'AVAILABLE', updated_at = now()
         returning id`,
        [id, typeId, courtName],
      )
    ).id;
  const standardCourtIds: string[] = [];
  for (let i = 1; i <= 5; i++) standardCourtIds.push(await court(`E2E Sân ${i}`, standardTypeId));
  const vipCourtIds: string[] = [];
  for (let i = 1; i <= 2; i++) vipCourtIds.push(await court(`E2E VIP ${i}`, vipTypeId));

  for (const serviceId of serviceIds) {
    await client.query(
      `insert into branch_services (branch_id, service_id, price, status)
       select $1, s.id, s.default_price, 'ENABLED' from services s where s.id = $2
       on conflict (branch_id, service_id) do update set status = 'ENABLED', price = excluded.price, updated_at = now()`,
      [id, serviceId],
    );
  }
  return { id, name, standardCourtIds, vipCourtIds };
}

async function upsertStaff(client: PoolClient, alias: StaffAlias, passwordHash: string): Promise<RunUser> {
  const { email, fullName, role } = STAFF[alias];
  const existing = await client.query<{ id: string }>(`select id from users where lower(email) = lower($1)`, [email]);
  let id: string;
  if (existing.rows.length > 0) {
    id = existing.rows[0].id;
    await client.query(
      `update users set password_hash = $2, full_name = $3, full_name_normalized = $4, role = $5::user_role, status = 'ACTIVE',
              lock_reason = null, locked_at = null, locked_by = null, locked_until = null, failed_login_count = 0, last_failed_login_at = null,
              is_email_verified = true, is_2fa_enabled = false, must_change_password = false, updated_at = now()
        where id = $1`,
      [id, passwordHash, fullName, normalizeVietnamese(fullName), role],
    );
  } else {
    id = (
      await one<{ id: string }>(
        client,
        `insert into users (email, password_hash, full_name, full_name_normalized, role, status, is_email_verified)
         values ($1, $2, $3, $4, $5::user_role, 'ACTIVE', true) returning id`,
        [email, passwordHash, fullName, normalizeVietnamese(fullName), role],
      )
    ).id;
  }
  return { id, email, fullName };
}

// Mỗi người một chỗ làm đang hiệu lực, mỗi chi nhánh một Quản lý (index của BE): kết thúc phân công khác rồi mới gán
async function assign(client: PoolClient, userId: string, branchId: string, role: "MANAGER" | "STAFF"): Promise<void> {
  await client.query(
    `update user_branches set is_active = false, ended_at = now()
      where is_active and ((user_id = $1 and not (branch_id = $2 and role = $3::user_branch_role))
                           or ($3 = 'MANAGER' and branch_id = $2 and role = 'MANAGER' and user_id <> $1))`,
    [userId, branchId, role],
  );
  await client.query(
    `insert into user_branches (user_id, branch_id, role, is_active)
     select $1, $2, $3::user_branch_role, true
      where not exists (select 1 from user_branches where user_id = $1 and branch_id = $2 and role = $3::user_branch_role and is_active)`,
    [userId, branchId, role],
  );
}

async function insertCustomer(client: PoolClient, runId: string, alias: CustomerAlias, passwordHash: string, tierId: string, points: number): Promise<RunUser> {
  const email = `e2e-${runId}-${CUSTOMER_SUFFIX[alias]}@smashcourt.test`;
  const fullName = `E2E ${alias} ${runId}`;
  const phone = `09${randomInt(10_000_000, 99_999_999)}`;
  const id = (
    await one<{ id: string }>(
      client,
      `insert into users (email, password_hash, full_name, full_name_normalized, phone, role, status, is_email_verified)
       values ($1, $2, $3, $4, $5, 'CUSTOMER', 'ACTIVE', true) returning id`,
      [email, passwordHash, fullName, normalizeVietnamese(fullName), phone],
    )
  ).id;
  await client.query(`insert into customer_loyalty (user_id, tier_id, total_points) values ($1, $2, $3)`, [id, tierId, points]);
  return { id, email, fullName };
}

// Lịch sử đã kết thúc từ trước lượt: ngày chơi ở quá khứ, created_at trước ngày chơi (nằm ngoài khoảng K-SC6 của lượt),
// mã booking lấy từ sequence của BE nên không trùng. Các loại đơn (đếm đúng cách CustomerHistoryCalculator, xem `history.ts`):
// - NO_SHOW / COMPLETED: không có hóa đơn (lịch sử chỉ đọc trạng thái và giờ kết thúc ca chơi);
// - CANCELLED = hết hạn thanh toán do hệ thống hủy;
// - CANCELLED_AFTER_PAYMENT = khách hủy sau khi đã trả cọc (Payment SUCCESS qua VNPay): hoàn 100 % là hủy sớm, hoàn < 100 % là hủy muộn.
//   Chèn đủ hóa đơn + Payment + Refund COMPLETED (hoàn 0 % không có Refund, BE không tạo khoản hoàn 0 đ) và cancel_refund_percent, để sổ cái
//   khớp luật SC6-8…15 (hóa đơn REFUNDED khi có khoản hoàn, như BE sau khi nhân viên xác nhận hoàn; PARTIALLY_PAID khi hoàn 0 %, không khoản hoàn;
//   `processed_by` = chủ hệ thống thay cho nhân viên xác nhận) nếu bộ kiểm có quét tới (đơn nằm ngoài khoảng created_at / updated_at của lượt nên thường không quét).
// Dòng sân để is_active = false: lịch sử đếm mọi dòng sân, còn ràng buộc chống trùng giờ chỉ xét dòng đang hoạt động, nên các lượt
// dựng sau (cùng sân, cùng giờ trong quá khứ) không đụng nhau.
async function insertPastBooking(
  client: PoolClient,
  customerId: string,
  branchId: string,
  courtId: string,
  past: PastBooking,
  processedBy: string,
): Promise<void> {
  const refundPercent = past.status === "CANCELLED_AFTER_PAYMENT" ? past.refundPercent : null;
  if (refundPercent !== null && !(refundPercent >= 0 && refundPercent <= 100)) throw new Error(`E2E seed: tỷ lệ hoàn ${refundPercent} ngoài 0…100`);
  // Mốc hủy theo chính sách hoàn tiền: > 24 giờ (100 %), 2–24 giờ, dưới 2 giờ (0 %); hết hạn thanh toán do hệ thống hủy 10 phút sau khi đặt
  const cancelKind =
    past.status === "CANCELLED"
      ? "expired"
      : refundPercent === null
        ? null
        : refundPercent >= 100
          ? "early"
          : refundPercent > 0
            ? "mid"
            : "last";
  const bookingStatus = refundPercent === null ? past.status : refundPercent > 0 ? "CANCELLED_REFUNDED" : "CANCELLED";
  const customerCancel = refundPercent !== null;

  const booking = await one<{ id: string; created_at: Date; cancelled_at: Date | null }>(
    client,
    `with d as (select ((now() at time zone '${VN_TZ}')::date - $4::int) as play_date)
     insert into bookings (branch_id, customer_id, booking_date, status, source, created_by, booking_code, created_at, updated_at,
                           cancelled_by, cancelled_at, cancel_source, cancel_reason, cancel_refund_percent)
     select $1, $2, d.play_date, $3::booking_status, 'ONLINE', $2,
            'BK-' || to_char(d.play_date - 1, 'YYYYMMDD') || '-' || lpad(nextval('booking_code_seq')::text, 6, '0'),
            (d.play_date - 1 + time '10:00') at time zone '${VN_TZ}', (d.play_date - 1 + time '10:00') at time zone '${VN_TZ}',
            null,
            case $5::text
              when 'expired' then (d.play_date - 1 + time '10:10') at time zone '${VN_TZ}'
              when 'early' then (d.play_date - 1 + time '10:10') at time zone '${VN_TZ}'
              when 'mid' then (d.play_date + $6::time - interval '5 hours') at time zone '${VN_TZ}'
              when 'last' then (d.play_date + $6::time - interval '1 hour') at time zone '${VN_TZ}'
            end,
            case when $5::text is null then null when $7 then 'CUSTOMER'::cancel_source_enum else 'SYSTEM'::cancel_source_enum end,
            case when $5::text is null then null when $7 then 'CUSTOMER_CANCELLED'::booking_cancel_reason else 'PAYMENT_EXPIRED'::booking_cancel_reason end,
            $8::numeric
       from d returning id, created_at, cancelled_at`,
    [branchId, customerId, bookingStatus, past.daysAgo, cancelKind, past.start, customerCancel, refundPercent],
  );
  await client.query(
    `insert into booking_courts (booking_id, court_id, date, start_time, end_time, is_active)
     values ($1, $2, (now() at time zone '${VN_TZ}')::date - $3::int, $4::time, $5::time, false)`,
    [booking.id, courtId, past.daysAgo, past.start, past.end],
  );
  if (refundPercent === null) return;

  const refundAmount = roundVnd((SEED_DEPOSIT_AMOUNT * refundPercent) / 100);
  const invoice = await one<{ id: string }>(
    client,
    `insert into invoices (booking_id, court_fee, service_fee, final_total, payment_status, created_at, updated_at, invoice_code,
                          deposit_rate, deposit_amount, deposit_source)
     values ($1, $2::numeric, 0, $2::numeric, $3::invoice_payment_status, $4::timestamptz, $4::timestamptz,
             'INV-' || to_char(($4::timestamptz at time zone '${VN_TZ}')::date, 'YYYYMMDD') || '-' || lpad(nextval('invoice_code_seq')::text, 6, '0'),
             $5::numeric / $2::numeric, $5::numeric, 'TADSS')
     returning id`,
    [booking.id, SEED_COURT_FEE, refundAmount > 0 ? "REFUNDED" : "PARTIALLY_PAID", booking.created_at, SEED_DEPOSIT_AMOUNT],
  );
  const payment = await one<{ id: string }>(
    client,
    `insert into payments (invoice_id, method, amount, refunded_amount, status, transaction_ref, paid_at, created_at, updated_at)
     values ($1, 'VNPAY', $2::numeric, $3::numeric, 'SUCCESS', 'E2E-SEED-' || replace(gen_random_uuid()::text, '-', ''),
             $4::timestamptz + interval '5 minutes', $4::timestamptz, $4::timestamptz)
     returning id`,
    [invoice.id, SEED_DEPOSIT_AMOUNT, refundAmount, booking.created_at],
  );
  if (refundAmount > 0) {
    // created_at của khoản hoàn trùng cancelled_at của đơn: luật SC6-15 coi đó là khoản tạo trong chính lệnh hủy
    await client.query(
      `insert into refunds (payment_id, amount, refund_percent, status, processed_by, processed_at, created_at)
       values ($1, $2::numeric, $3::numeric, 'COMPLETED', $4, $5::timestamptz + interval '1 hour', $5::timestamptz)`,
      [payment.id, refundAmount, refundPercent, processedBy, booking.cancelled_at],
    );
  }
}

/**
 * Thêm một đơn đã kết thúc vào lịch sử khách GIỮA lượt (E2E-33: chơi đủ thêm một lần mà không phải chờ giờ chơi thật để check-in),
 * cùng cách dựng và cùng sân lịch sử như lúc seed. Chỉ dùng cho khách thử của lượt đang chạy.
 */
export async function addPastBooking(customerId: string, past: PastBooking): Promise<void> {
  const run = loadRun();
  if (!Object.values(run.users).some((user) => user.id === customerId)) throw new Error("E2E: chỉ thêm lịch sử cho khách thử của lượt");
  await transaction((client) => insertPastBooking(client, customerId, run.branches.B.id, run.branches.B.standardCourtIds[4], past, run.users["OWNER-1"].id));
}

export async function seed(): Promise<RunState> {
  const runId = newRunId();
  const password = randomBytes(18).toString("base64url");
  const passwordHash = await bcrypt.hash(password, BCRYPT_WORK_FACTOR);

  const state = await transaction(async (client) => {
    const standardTypeId = await courtTypeId(client, "Tiêu chuẩn");
    const vipTypeId = await courtTypeId(client, "VIP");
    const { rows: services } = await client.query<{ id: string; name: string }>(
      `select id, name from services where name = any($1) and status = 'ACTIVE' order by name`,
      [SERVICE_NAMES],
    );
    if (services.length !== SERVICE_NAMES.length) throw new Error(`E2E seed: thiếu dịch vụ ${SERVICE_NAMES.join(", ")}`);
    const serviceIds = services.map((s) => s.id);

    const branches = {
      A: await upsertBranch(client, BRANCH_NAMES.A, standardTypeId, vipTypeId, serviceIds),
      B: await upsertBranch(client, BRANCH_NAMES.B, standardTypeId, vipTypeId, serviceIds),
    };

    const users = {} as Record<Alias, RunUser>;
    for (const alias of Object.keys(STAFF) as StaffAlias[]) users[alias] = await upsertStaff(client, alias, passwordHash);
    await assign(client, users["MGR-A1"].id, branches.A.id, "MANAGER");
    await assign(client, users["MGR-B1"].id, branches.B.id, "MANAGER");
    await assign(client, users["STAFF-A1"].id, branches.A.id, "STAFF");

    // Hạng thấp nhất cho mọi khách, CUS-SLV hạng thứ hai, CUS-P5 hạng thứ ba = GOLD (đặc tả E2E Mục 3.1); hạng lấy từ DB theo min_points tăng dần
    const { rows: tiers } = await client.query<{ id: string; min_points: number }>(`select id, min_points from loyalty_tiers order by min_points`);
    const tierCount = Object.values(CUSTOMER_TIER_INDEX).reduce((max, index) => Math.max(max, index ?? 0), 0) + 1;
    if (tiers.length < tierCount) throw new Error(`E2E seed: cần ít nhất ${tierCount} hạng thành viên, DB có ${tiers.length}`);
    for (const alias of CUSTOMER_ALIASES) {
      const tier = tiers[CUSTOMER_TIER_INDEX[alias] ?? 0];
      users[alias] = await insertCustomer(client, runId, alias, passwordHash, tier.id, tier.min_points);
    }

    const historyCourt = branches.B.standardCourtIds[4];
    for (const alias of CUSTOMER_ALIASES) {
      for (const past of SEED_HISTORY[alias] ?? []) await insertPastBooking(client, users[alias].id, branches.B.id, historyCourt, past, users["OWNER-1"].id);
    }

    // PROMO-PCT: 10 %, trần 50.000 đ, hiệu lực từ hôm nay 30 ngày; khuyến mãi của BE dùng chung mọi chi nhánh nên dọn về INACTIVE sau lượt
    const { id: promotionId } = await one<{ id: string }>(
      client,
      `insert into promotions (name, code, description, discount_type, discount_value, max_discount_amount, start_date, end_date, status)
       values ('[E2E] Giảm 10 % (thử)', $1, 'Khuyến mãi của bộ kiểm thử E2E', 'PERCENT', 10, 50000,
               (now() at time zone '${VN_TZ}')::date, (now() at time zone '${VN_TZ}')::date + 30, 'ACTIVE')
       on conflict (code) do update set status = 'ACTIVE', discount_type = 'PERCENT', discount_value = 10, max_discount_amount = 50000,
                                        start_date = excluded.start_date, end_date = excluded.end_date, updated_at = now()
       returning id`,
      [PROMOTION_CODE],
    );

    return { runId, createdAt: new Date().toISOString(), password, users, branches, promotionId, serviceIds } satisfies RunState;
  });

  saveRun(state);
  return state;
}
