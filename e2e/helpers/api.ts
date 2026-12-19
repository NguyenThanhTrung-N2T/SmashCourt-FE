// Gọi BE của bản deploy trực tiếp ở 127.0.0.1:8080 (không qua ngrok) bằng quyền của một vai trò (plan F17 Mục 3):
// dựng đơn nền, hủy đơn thừa (P6-72: không để đơn của khách dùng chung hết hạn), đọc chi tiết để đối chiếu.
//
// Phiên đăng nhập: BE thu hồi MỌI refresh token cũ khi đăng nhập và xoay token ở mỗi lần refresh. Vì vậy
// - trong kịch bản dùng `apiFor(context)`: lấy refresh cookie của chính context trình duyệt đó, refresh ở BE local, ghi cookie mới
//   trở lại context ⇒ trình duyệt và API dùng chung một chuỗi token, không làm nhau bị đăng xuất;
// - `apiLogin(alias)` đăng nhập mới (làm phiên trình duyệt cũ của vai trò đó mất hiệu lực): chỉ dùng ở bước dọn khi không còn trình duyệt.
import type { BrowserContext } from "@playwright/test";
import { env, loadRun, type Alias } from "../setup/env";

const REFRESH_COOKIE = "RefreshToken";

/** Lỗi theo envelope của BE (`{ success, code, message, data, errors }`) hoặc lỗi 401/403 của JWT */
export class BeApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

interface Envelope<T> {
  success?: boolean;
  code?: string;
  message?: string;
  data?: T;
}

/** Response chưa diễn giải: HTTP status và body JSON (hoặc `null` nếu body rỗng / không phải JSON) */
export interface RawResponse {
  status: number;
  body: Record<string, unknown> | null;
}

async function fetchBe(method: string, path: string, init: { token?: string; cookie?: string; body?: unknown }): Promise<{ response: Response; text: string }> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.cookie) headers.Cookie = init.cookie;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${env.apiUrl}${path}`, {
    method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { response, text: await response.text() };
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = text ? JSON.parse(text) : null;
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Gọi BE không kèm đăng nhập, trả nguyên status + body (E2E-08: 401 không theo envelope) */
export async function rawRequest(method: string, path: string, body?: unknown): Promise<RawResponse> {
  const { response, text } = await fetchBe(method, path, { body });
  return { status: response.status, body: parseJson(text) };
}

async function send<T>(method: string, path: string, init: { token?: string; cookie?: string; body?: unknown } = {}): Promise<{ data: T; response: Response }> {
  const { response, text } = await fetchBe(method, path, init);
  let envelope: Envelope<T> = {};
  try {
    envelope = text ? (JSON.parse(text) as Envelope<T>) : {};
  } catch {
    envelope = { message: text.slice(0, 200) };
  }
  if (!response.ok || envelope.success === false) {
    throw new BeApiError(response.status, envelope.code, `${method} ${path} → ${response.status} ${envelope.code ?? ""} ${envelope.message ?? ""}`.trim());
  }
  return { data: envelope.data as T, response };
}

// Hết hạn của access token (JWT exp), trừ hao 30 giây
function expiresAtMs(token: string): number {
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as { exp?: number };
  return ((payload.exp ?? 0) - 30) * 1000;
}

export class BeApi {
  private accessToken: string | null = null;

  constructor(private readonly obtainToken: () => Promise<string>) {}

  private async token(): Promise<string> {
    if (!this.accessToken || Date.now() >= expiresAtMs(this.accessToken)) this.accessToken = await this.obtainToken();
    return this.accessToken;
  }

  async get<T>(path: string): Promise<T> {
    return (await send<T>("GET", path, { token: await this.token() })).data;
  }

  async post<T>(path: string, body?: unknown): Promise<T> {
    return (await send<T>("POST", path, { token: await this.token(), body: body ?? {} })).data;
  }

  /** Gọi cùng phiên nhưng không ném lỗi: trả nguyên status + body (kiểm 403 / 409 và dạng body) */
  async raw(method: string, path: string, body?: unknown): Promise<RawResponse> {
    const { response, text } = await fetchBe(method, path, { token: await this.token(), body: method === "GET" ? undefined : (body ?? {}) });
    return { status: response.status, body: parseJson(text) };
  }
}

/** API dùng chung phiên với một context trình duyệt đã đăng nhập (cookie refresh của BE công khai qua ngrok) */
export function apiFor(context: BrowserContext): BeApi {
  return new BeApi(async () => {
    const cookie = (await context.cookies()).find((c) => c.name === REFRESH_COOKIE);
    if (!cookie) throw new Error("E2E: context chưa đăng nhập (không có cookie RefreshToken)");
    const { data, response } = await send<{ accessToken: string }>("POST", "/api/auth/refresh", { cookie: `${REFRESH_COOKIE}=${cookie.value}` });
    const rotated = /RefreshToken=([^;]+)/.exec(response.headers.get("set-cookie") ?? "");
    if (!rotated) throw new Error("E2E: BE không trả RefreshToken mới khi refresh");
    // Ghi token mới (giữ nguyên dạng đã mã hóa như trình duyệt nhận) vào đúng cookie của context để lần tải trang sau vẫn đăng nhập
    await context.addCookies([{ ...cookie, value: rotated[1] }]);
    return data.accessToken;
  });
}

/** Đăng nhập mới bằng API: thu hồi mọi phiên khác của vai trò đó. Chỉ dùng ở bước dọn hoặc trước khi mở trình duyệt */
export function apiLogin(alias: Alias): BeApi {
  return new BeApi(async () => {
    const run = loadRun();
    const { data } = await send<{ status: string; accessToken?: string }>("POST", "/api/auth/login", {
      body: { email: run.users[alias].email, password: run.password },
    });
    if (data.status !== "Success" || !data.accessToken) throw new Error(`E2E: đăng nhập ${alias} không thành công (${data.status})`);
    return data.accessToken;
  });
}

// ===== Thao tác nghiệp vụ dùng lại =====

export interface CourtSlot {
  courtId: string;
  /** "HH:mm" theo giờ VN, mốc 30 phút */
  start: string;
  end: string;
}

export interface OnlineBookingResult {
  bookingId: string;
  bookingCode: string;
  status: string;
  paymentUrl: string | null;
  expiresAt: string | null;
  finalTotal: number;
  depositRate: number | null;
  depositAmount: number | null;
  remainingAmount: number | null;
  depositSource: string | null;
  approvalExpiresAt: string | null;
  /** Câu giải thích mức cọc bị nâng theo rủi ro; null khi không bị nâng */
  depositExplanation: string | null;
}

/** POST /api/bookings/online (khách; chi nhánh suy ra từ sân). `date` dạng yyyy-MM-dd theo giờ VN */
export async function createOnlineBooking(api: BeApi, date: string, courts: CourtSlot[], promotionId?: string): Promise<OnlineBookingResult> {
  return api.post<OnlineBookingResult>("/api/bookings/online", {
    bookingDate: date,
    courts: courts.map((c) => ({ courtId: c.courtId, startTime: `${c.start}:00`, endTime: `${c.end}:00` })),
    promotionId: promotionId ?? null,
  });
}

/** POST /api/me/bookings/{id}/cancel (khách tự hủy) */
export async function cancelAsCustomer(api: BeApi, bookingId: string): Promise<void> {
  await api.post(`/api/me/bookings/${bookingId}/cancel`);
}

/** POST /api/bookings/{id}/cancel (nhân viên, Quản lý, chủ) */
export async function cancelAsStaff(api: BeApi, bookingId: string): Promise<void> {
  await api.post(`/api/bookings/${bookingId}/cancel`);
}

/** POST /api/bookings/{id}/complete-payment (nhân viên trở lên): thu phần còn lại của đơn đã chơi xong (`PENDING_PAYMENT`) ⇒ `COMPLETED` */
export async function completePayment(api: BeApi, bookingId: string): Promise<void> {
  await api.post(`/api/bookings/${bookingId}/complete-payment`);
}

/** POST /api/bookings/{id}/reject (Quản lý, chủ) */
export async function rejectApproval(api: BeApi, bookingId: string, reason = "E2E: dọn đơn thử"): Promise<void> {
  await api.post(`/api/bookings/${bookingId}/reject`, { reason });
}
