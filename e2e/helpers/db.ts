// Đọc / chỉnh DB của bản deploy cho E2E (P6-70): database `smashcourt` (BE) và `tadss` (K-DEC, K-OVR, K-OUT).
// Chỉ các thao tác đặc tả E2E cho phép: rút hạn (SQL ở handoff Mục 4.4), đọc trạng thái để đối chiếu. Không sửa tiền, không xóa dữ liệu.
import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { env } from "../setup/env";

let smashcourtPool: Pool | null = null;
let tadssPool: Pool | null = null;

function smashcourt(): Pool {
  smashcourtPool ??= new Pool({ connectionString: env.dbUrl(), max: 3 });
  return smashcourtPool;
}

function tadss(): Pool {
  tadssPool ??= new Pool({ connectionString: env.tadssDbUrl(), max: 2 });
  return tadssPool;
}

export async function query<T extends QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await smashcourt().query<T>(sql, params)).rows;
}

export async function queryTadss<T extends QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await tadss().query<T>(sql, params)).rows;
}

/** Chạy trong một transaction; lỗi thì rollback toàn bộ */
export async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await smashcourt().connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function closeDb(): Promise<void> {
  await Promise.all([smashcourtPool?.end(), tadssPool?.end()]);
  smashcourtPool = null;
  tadssPool = null;
}

export interface BookingRow extends QueryResultRow {
  id: string;
  booking_code: string;
  status: string;
  source: string;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  cancel_source: string | null;
  tadss_decision_id: string | null;
  approval_expires_at: Date | null;
  approval_result: string | null;
  approval_resolved_by: string | null;
  tadss_outcome_reported_at: Date | null;
  cancel_refund_percent: string | null;
  /** Câu giải thích mức cọc bị nâng theo rủi ro (BE soạn từ `riskAssessment`); null khi không bị nâng */
  deposit_explanation: string | null;
}

export async function getBooking(idOrCode: string): Promise<BookingRow> {
  const rows = await query<BookingRow>(
    `select id, booking_code, status, source, cancelled_at, cancel_reason, cancel_source, tadss_decision_id, approval_expires_at, approval_result,
            approval_resolved_by, tadss_outcome_reported_at, cancel_refund_percent, deposit_explanation
       from bookings where id::text = $1 or booking_code = $1`,
    [idOrCode],
  );
  if (rows.length !== 1) throw new Error(`E2E: không tìm thấy booking ${idOrCode}`);
  return rows[0];
}

export interface InvoiceRow extends QueryResultRow {
  id: string;
  court_fee: string;
  service_fee: string;
  loyalty_discount_amount: string;
  promotion_discount_amount: string;
  final_total: string;
  payment_status: string;
  deposit_rate: string | null;
  deposit_amount: string | null;
  deposit_source: string | null;
  expires_at: Date | null;
  hold_deadline: Date | null;
}

export async function getInvoice(bookingId: string): Promise<InvoiceRow> {
  const rows = await query<InvoiceRow>(
    `select id, court_fee, service_fee, loyalty_discount_amount, promotion_discount_amount, final_total, payment_status, deposit_rate, deposit_amount, deposit_source, expires_at, hold_deadline
       from invoices where booking_id = $1`,
    [bookingId],
  );
  if (rows.length !== 1) throw new Error(`E2E: booking ${bookingId} không có đúng một hóa đơn`);
  return rows[0];
}

export interface PaymentRow extends QueryResultRow {
  id: string;
  method: string;
  amount: string;
  status: string;
  transaction_ref: string | null;
  created_at: Date;
}

export async function getPayments(bookingId: string): Promise<PaymentRow[]> {
  return query<PaymentRow>(
    `select p.id, p.method, p.amount, p.status, p.transaction_ref, p.created_at
       from payments p join invoices i on i.id = p.invoice_id
      where i.booking_id = $1 order by p.created_at`,
    [bookingId],
  );
}

/** Giao dịch VNPay đang chờ mới nhất của đơn (link vừa tạo) */
export async function getPendingVnPay(bookingId: string): Promise<PaymentRow> {
  const pending = (await getPayments(bookingId)).filter((p) => p.method === "VNPAY" && p.status === "PENDING" && p.transaction_ref);
  if (pending.length === 0) throw new Error(`E2E: booking ${bookingId} chưa có giao dịch VNPay đang chờ`);
  return pending[pending.length - 1];
}

/** Khóa slot còn hạn của đơn */
export async function getActiveSlotLocks(bookingId: string): Promise<{ court_id: string; expires_at: Date }[]> {
  return query(`select court_id, expires_at from slot_locks where booking_id = $1 and expires_at > now() order by expires_at`, [bookingId]);
}

/** Số khoản hoàn tiền của đơn */
export async function countRefunds(bookingId: string): Promise<number> {
  const rows = await query<{ n: string }>(
    `select count(*) as n from refunds r join payments p on p.id = r.payment_id join invoices i on i.id = p.invoice_id where i.booking_id = $1`,
    [bookingId],
  );
  return Number(rows[0].n);
}

/** Các khoản hoàn tiền của đơn (số tiền, trạng thái) */
export async function getRefunds(bookingId: string): Promise<{ amount: string; refund_percent: string | null; status: string }[]> {
  return query(
    `select r.amount, r.refund_percent, r.status from refunds r join payments p on p.id = r.payment_id join invoices i on i.id = p.invoice_id
      where i.booking_id = $1 order by r.created_at`,
    [bookingId],
  );
}

/** Rút hạn duyệt còn `seconds` giây (handoff Mục 4.4); job hết hạn duyệt chạy mỗi phút */
export async function shortenApprovalDeadline(bookingId: string, seconds = 60): Promise<void> {
  await query(`update bookings set approval_expires_at = now() + make_interval(secs => $2) where id = $1`, [bookingId, seconds]);
}

/** Rút hạn trả cọc còn `seconds` giây: hóa đơn và khóa slot cùng mốc (handoff Mục 4.4); job hết hạn thanh toán chạy mỗi phút */
export async function shortenPaymentDeadline(bookingId: string, seconds = 60): Promise<void> {
  await transaction(async (client) => {
    await client.query(`update invoices set expires_at = now() + make_interval(secs => $2) where booking_id = $1`, [bookingId, seconds]);
    await client.query(`update slot_locks set expires_at = now() + make_interval(secs => $2) where booking_id = $1`, [bookingId, seconds]);
  });
}

// ===== TADSS (database `tadss`): K-DEC, K-OVR, K-OUT =====

export interface DecisionRow extends QueryResultRow {
  decision_id: string;
  reservation_id: string;
  role: string;
  status: string;
  strategy_name: string;
  strategy_version: string | null;
  deposit_rate: string | null;
  deposit_amount: string | null;
  reason_code: string | null;
  execution_type: string;
  fallback_used: boolean;
  approval_expires_at: Date | null;
  idempotency_key: string | null;
  correlation_id: string | null;
}

const DECISION_COLUMNS = `decision_id, reservation_id, role, status, strategy_name, strategy_version, deposit_rate, deposit_amount, reason_code, execution_type,
            fallback_used, approval_expires_at, idempotency_key, correlation_id`;

export async function getDecision(decisionId: string): Promise<DecisionRow> {
  const rows = await queryTadss<DecisionRow>(
    `select ${DECISION_COLUMNS} from tadss.decision_executions where decision_id = $1 order by created_at desc limit 1`,
    [decisionId],
  );
  if (rows.length !== 1) throw new Error(`E2E: TADSS không có quyết định ${decisionId}`);
  return rows[0];
}

/** K-DEC: các dòng `PRIMARY` của booking (đặc tả E2E Mục 4.3 đòi đúng một dòng) */
export async function getPrimaryDecisions(bookingId: string): Promise<DecisionRow[]> {
  return queryTadss<DecisionRow>(
    `select ${DECISION_COLUMNS} from tadss.decision_executions where reservation_id = $1 and role = 'PRIMARY' order by created_at`,
    [bookingId],
  );
}

/** Quyết định kèm request / response đã lưu (JSON của contract v3) — nhóm R đối chiếu sự kiện lịch sử và `riskAssessment` */
export interface DecisionWithPayload extends DecisionRow {
  request_payload: Record<string, unknown>;
  response_payload: Record<string, unknown>;
}

/** Mọi dòng quyết định (PRIMARY và SHADOW) của booking, cũ trước */
export async function getDecisionsWithPayload(bookingId: string): Promise<DecisionWithPayload[]> {
  return queryTadss<DecisionWithPayload>(
    `select ${DECISION_COLUMNS}, request_payload, response_payload from tadss.decision_executions where reservation_id = $1 order by created_at`,
    [bookingId],
  );
}

/** Số quyết định TADSS (mọi vai trò) gắn với booking — K-NODEC khi bằng 0 */
export async function countDecisions(bookingId: string): Promise<number> {
  const rows = await queryTadss<{ n: string }>(`select count(*) as n from tadss.decision_executions where reservation_id = $1`, [bookingId]);
  return Number(rows[0].n);
}

export interface OverrideRow extends QueryResultRow {
  action: string;
  deposit_rate: string | null;
  deposit_amount: string | null;
  actor_id: string;
  idempotency_key: string;
}

export async function getOverrides(decisionId: string): Promise<OverrideRow[]> {
  return queryTadss<OverrideRow>(
    `select action, deposit_rate, deposit_amount, actor_id, idempotency_key from tadss.decision_overrides where decision_id = $1 order by created_at`,
    [decisionId],
  );
}

export async function getOutcomes(decisionId: string): Promise<{ outcome: string; occurred_at: Date }[]> {
  return queryTadss(`select outcome, occurred_at from tadss.decision_outcomes where decision_id = $1 order by reported_at`, [decisionId]);
}
