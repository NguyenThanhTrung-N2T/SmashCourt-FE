import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

// Client API đọc địa chỉ BE lúc nạp module: đặt trước khi import (máy chạy test không có .env)
process.env.NEXT_PUBLIC_API_BASE_URL ??= "http://be.test";
const { fetchCancelPolicies } = await import("@/src/api/cancel-policy.api");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Call {
  url: string;
  method: string;
  headers: Headers;
}

/** Thay fetch bằng bản trả `body` với `status`; trả danh sách lời gọi đã nhận */
function stubFetch(status: number, body: unknown): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", headers: new Headers(init?.headers) });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  return calls;
}

const policy = (hoursBefore: number, refundPercent: number) => ({
  id: `p-${hoursBefore}`,
  hoursBefore,
  refundPercent,
  description: null,
  createdAt: "27/03/2026 20:54:54",
  updatedAt: "27/03/2026 20:54:54",
});

// E2E-16 (05/12): gọi fetch thẳng thiếu header ngrok ⇒ ngrok trả trang cảnh báo không có CORS, trình duyệt chặn,
// màn hủy dùng mốc mặc định đoán sai (2 giờ trước giờ chơi hiện 0 % thay vì 50 %) — P6-76
describe("fetchCancelPolicies", () => {
  it("gọi GET /api/cancel-policies kèm header bỏ trang cảnh báo của ngrok", async () => {
    const calls = stubFetch(200, { success: true, code: "SUCCESS", data: [] });
    await fetchCancelPolicies();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].url, `${process.env.NEXT_PUBLIC_API_BASE_URL?.replace(/\/$/, "")}/api/cancel-policies`);
    assert.equal(calls[0].headers.get("ngrok-skip-browser-warning"), "true");
  });

  it("trả đúng các mốc của BE, sắp theo số giờ giảm dần", async () => {
    stubFetch(200, { success: true, code: "SUCCESS", data: [policy(0, 0), policy(24, 100), policy(2, 50)] });
    const policies = await fetchCancelPolicies();
    assert.deepEqual(
      policies.map((p) => [p.hoursBefore, p.refundPercent]),
      [
        [24, 100],
        [2, 50],
        [0, 0],
      ],
    );
  });

  it("BE trả lỗi ⇒ ném lỗi, không tự điền mốc mặc định", async () => {
    stubFetch(500, { success: false, code: "INTERNAL_ERROR", message: "Lỗi hệ thống" });
    await assert.rejects(fetchCancelPolicies());
  });

  it("BE không có mốc nào ⇒ danh sách rỗng", async () => {
    stubFetch(200, { success: true, code: "SUCCESS", data: null });
    assert.deepEqual(await fetchCancelPolicies(), []);
  });
});
