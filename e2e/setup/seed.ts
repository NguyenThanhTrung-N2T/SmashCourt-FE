// Dựng dữ liệu thử cho một lượt E2E (plan F17 Mục 2, P6-72) trên DB của bản deploy, trong MỘT transaction, chạy lại được nhiều lần.
// - Chi nhánh thử riêng CN-A, CN-B (BE chỉ cho một Quản lý / chi nhánh): 5 sân "Tiêu chuẩn" + 2 sân VIP, giờ mở 06:00–22:00
//   (khung giờ có giá của hệ thống chỉ từ 06:00 tới 22:00), hai dịch vụ bán tại quầy.
// - Nhân viên, Quản lý, chủ dùng lại (email cố định), đặt lại mật khẩu mỗi lượt; khách tạo MỚI mỗi lượt (lịch sử khách là đầu vào TADSS).
// - Lịch sử dựng sẵn: CUS-REVIEW 2 lần không đến, CUS-NOSHOW 1 lần, CUS-EXPIRY 5 lần hết hạn thanh toán (đều đã kết thúc, tạo trước lượt).
// Không gọi BE: dữ liệu chỉ là dòng trong bảng, BE không giữ cache nên thấy ngay. Mật khẩu ngẫu nhiên chỉ ghi vào e2e/.auth/secret.json.
import { randomBytes, randomInt } from "node:crypto";
import bcrypt from "bcryptjs";
import type { PoolClient } from "pg";
import { transaction } from "../helpers/db";
import { CUSTOMER_ALIASES, saveRun, type Alias, type CustomerAlias, type RunBranch, type RunState, type RunUser, type StaffAlias } from "./env";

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

interface PastBooking {
  daysAgo: number;
  start: string;
  end: string;
  status: "NO_SHOW" | "CANCELLED";
}

// Lịch sử đã kết thúc từ trước lượt: ngày chơi ở quá khứ, created_at trước ngày chơi (nằm ngoài khoảng K-SC6 của lượt),
// mã booking lấy từ sequence của BE nên không trùng. CANCELLED = hết hạn thanh toán do hệ thống hủy (cách CustomerHistoryCalculator đếm).
// Dòng sân để is_active = false: lịch sử đếm mọi dòng sân, còn ràng buộc chống trùng giờ chỉ xét dòng đang hoạt động, nên các lượt
// dựng sau (cùng sân, cùng giờ trong quá khứ) không đụng nhau.
async function insertPastBooking(client: PoolClient, customerId: string, branchId: string, courtId: string, past: PastBooking): Promise<void> {
  const cancelled = past.status === "CANCELLED";
  const { id } = await one<{ id: string }>(
    client,
    `with d as (select ((now() at time zone '${VN_TZ}')::date - $4::int) as play_date)
     insert into bookings (branch_id, customer_id, booking_date, status, source, created_by, booking_code, created_at, updated_at,
                           cancelled_at, cancel_source, cancel_reason)
     select $1, $2, d.play_date, $3::booking_status, 'ONLINE', $2,
            'BK-' || to_char(d.play_date - 1, 'YYYYMMDD') || '-' || lpad(nextval('booking_code_seq')::text, 6, '0'),
            (d.play_date - 1 + time '10:00') at time zone '${VN_TZ}', (d.play_date - 1 + time '10:00') at time zone '${VN_TZ}',
            case when $5 then (d.play_date - 1 + time '10:10') at time zone '${VN_TZ}' end,
            case when $5 then 'SYSTEM'::cancel_source_enum end,
            case when $5 then 'PAYMENT_EXPIRED'::booking_cancel_reason end
       from d returning id`,
    [branchId, customerId, past.status, past.daysAgo, cancelled],
  );
  await client.query(
    `insert into booking_courts (booking_id, court_id, date, start_time, end_time, is_active)
     values ($1, $2, (now() at time zone '${VN_TZ}')::date - $3::int, $4::time, $5::time, false)`,
    [id, courtId, past.daysAgo, past.start, past.end],
  );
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

    // Hạng thấp nhất cho mọi khách, CUS-SLV hạng thứ hai (đặc tả E2E Mục 3.1)
    const { rows: tiers } = await client.query<{ id: string; min_points: number }>(`select id, min_points from loyalty_tiers order by min_points limit 2`);
    if (tiers.length !== 2) throw new Error("E2E seed: cần ít nhất hai hạng thành viên");
    for (const alias of CUSTOMER_ALIASES) {
      const tier = alias === "CUS-SLV" ? tiers[1] : tiers[0];
      users[alias] = await insertCustomer(client, runId, alias, passwordHash, tier.id, tier.min_points);
    }

    const historyCourt = branches.B.standardCourtIds[4];
    for (const daysAgo of [3, 2]) {
      await insertPastBooking(client, users["CUS-REVIEW"].id, branches.B.id, historyCourt, { daysAgo, start: "08:00", end: "09:00", status: "NO_SHOW" });
    }
    await insertPastBooking(client, users["CUS-NOSHOW"].id, branches.B.id, historyCourt, { daysAgo: 3, start: "10:00", end: "11:00", status: "NO_SHOW" });
    for (const daysAgo of [10, 9, 8, 7, 6]) {
      await insertPastBooking(client, users["CUS-EXPIRY"].id, branches.B.id, historyCourt, { daysAgo, start: "08:00", end: "09:00", status: "CANCELLED" });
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
