import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AuthApiError, buildExpiredSessionError, isSessionEndedError } from "@/src/api/core/apiError";

const httpError = (status: number, code: string | null = null) =>
  new AuthApiError(`HTTP ${status}`, { status, code, payload: null });

// Lỗi khi đổi refresh token: chỉ 401 của BE là hết phiên (đăng xuất); mọi lỗi khác giữ phiên để thử lại (E2E nhóm B, 04/12)
describe("isSessionEndedError", () => {
  const ended: Array<[string, unknown]> = [
    ["401 TOKEN_INVALID (refresh token hết hạn / đã thu hồi / không có)", httpError(401, "TOKEN_INVALID")],
    ["401 ACCOUNT_LOCKED (tài khoản bị khóa)", httpError(401, "ACCOUNT_LOCKED")],
    ["401 UNAUTHORIZED (tài khoản không còn)", httpError(401, "UNAUTHORIZED")],
    ["phản hồi refresh thiếu access token", buildExpiredSessionError()],
  ];
  for (const [name, error] of ended) {
    it(`hết phiên: ${name}`, () => assert.equal(isSessionEndedError(error), true));
  }

  const temporary: Array<[string, unknown]> = [
    ["mất mạng (fetch ném TypeError)", new TypeError("Failed to fetch")],
    ["429 giới hạn tần suất", httpError(429, "TOO_MANY_REQUESTS")],
    ["500 lỗi máy chủ", httpError(500)],
    ["502 / 503 máy chủ chưa sẵn sàng", httpError(503)],
    ["403 (refresh không trả mã này)", httpError(403, "FORBIDDEN")],
    ["lỗi thường", new Error("boom")],
    ["giá trị không phải lỗi", "401"],
    ["null", null],
  ];
  for (const [name, error] of temporary) {
    it(`giữ phiên: ${name}`, () => assert.equal(isSessionEndedError(error), false));
  }
});
