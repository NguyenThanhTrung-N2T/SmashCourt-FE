import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AuthApiError } from "@/src/api/core/apiError";
import { resolveStaffActionError } from "@/src/features/booking/shared/utils/bookingActionError";

// Lỗi của check-out / hủy / xác nhận hoàn / thu tiền tại quầy: rẽ theo code, không dò chữ trong message (F4).
const apiError = (status: number, code: string | null, message: string) =>
  new AuthApiError(message, { status, code, payload: null });

const FALLBACK = "Checkout thất bại";

describe("resolveStaffActionError", () => {
  it("CONFLICT: giữ message BE, tải lại", () => {
    assert.deepEqual(
      resolveStaffActionError(apiError(409, "CONFLICT", "Đơn đã được xử lý bởi người khác"), FALLBACK),
      { message: "Đơn đã được xử lý bởi người khác", shouldReload: true, tone: "error" },
    );
  });

  it("CONFLICT không có message: dùng fallback, vẫn tải lại", () => {
    assert.deepEqual(resolveStaffActionError(apiError(409, "CONFLICT", ""), FALLBACK), {
      message: FALLBACK,
      shouldReload: true,
      tone: "error",
    });
  });

  it("BAD_REQUEST: giữ message BE, tải lại", () => {
    assert.deepEqual(
      resolveStaffActionError(apiError(400, "BAD_REQUEST", "Không thể hủy đơn ở trạng thái này"), FALLBACK),
      { message: "Không thể hủy đơn ở trạng thái này", shouldReload: true, tone: "error" },
    );
  });

  it("BAD_REQUEST không có message: dùng fallback, vẫn tải lại", () => {
    assert.deepEqual(resolveStaffActionError(apiError(400, "BAD_REQUEST", ""), FALLBACK), {
      message: FALLBACK,
      shouldReload: true,
      tone: "error",
    });
  });

  it("FORBIDDEN: giữ message BE, không tải lại", () => {
    assert.deepEqual(
      resolveStaffActionError(apiError(403, "FORBIDDEN", "Bạn không thuộc chi nhánh này"), FALLBACK),
      { message: "Bạn không thuộc chi nhánh này", shouldReload: false, tone: "error" },
    );
  });

  it("FORBIDDEN không có message: câu mặc định về quyền, không tải lại", () => {
    assert.deepEqual(resolveStaffActionError(apiError(403, "FORBIDDEN", ""), FALLBACK), {
      message: "Bạn không có quyền thao tác đơn này",
      shouldReload: false,
      tone: "error",
    });
  });

  it("NOT_FOUND: giữ message BE, tải lại", () => {
    assert.deepEqual(
      resolveStaffActionError(apiError(404, "NOT_FOUND", "Không tìm thấy khoản hoàn tiền"), FALLBACK),
      { message: "Không tìm thấy khoản hoàn tiền", shouldReload: true, tone: "error" },
    );
  });

  it("NOT_FOUND không có message: dùng fallback, vẫn tải lại", () => {
    assert.deepEqual(resolveStaffActionError(apiError(404, "NOT_FOUND", ""), FALLBACK), {
      message: FALLBACK,
      shouldReload: true,
      tone: "error",
    });
  });

  it("mã khác (INTERNAL_ERROR): dùng fallback, không tải lại", () => {
    assert.deepEqual(resolveStaffActionError(apiError(500, "INTERNAL_ERROR", "Lỗi nội bộ"), FALLBACK), {
      message: FALLBACK,
      shouldReload: false,
      tone: "error",
    });
  });

  it("AuthApiError không có code: dùng fallback, không tải lại", () => {
    assert.deepEqual(resolveStaffActionError(apiError(500, null, "boom"), FALLBACK), {
      message: FALLBACK,
      shouldReload: false,
      tone: "error",
    });
  });

  it("không phải AuthApiError (mất mạng): dùng fallback, không tải lại", () => {
    assert.deepEqual(resolveStaffActionError(new TypeError("Failed to fetch"), FALLBACK), {
      message: FALLBACK,
      shouldReload: false,
      tone: "error",
    });
    assert.deepEqual(resolveStaffActionError(undefined, FALLBACK), {
      message: FALLBACK,
      shouldReload: false,
      tone: "error",
    });
  });
});
