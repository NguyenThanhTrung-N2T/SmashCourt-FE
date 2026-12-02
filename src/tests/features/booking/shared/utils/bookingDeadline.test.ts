import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  APPROVAL_EXPIRED_MESSAGE,
  EXPIRY_RELOAD_OFFSETS_MS,
  getApprovalCountdownText,
  getCustomerPendingApprovalNotice,
  getSecondsRemaining,
  getStaffDeadlineLines,
  shouldShowApprovalDeadline,
} from "@/src/features/booking/shared/utils/bookingDeadline";
import { atInstant, describeEachTimeZone } from "@/src/tests/clock";

// BE trả giờ Việt Nam dạng "dd/MM/yyyy HH:mm:ss"; 10:30 giờ VN = 03:30Z.
const DEADLINE = "30/11/2026 10:30:00";
const DEADLINE_MS = Date.parse("2026-11-30T03:30:00Z");

describeEachTimeZone(() => {
  describe("getSecondsRemaining", () => {
    it("còn 90 giây ⇒ 90", () => {
      assert.equal(getSecondsRemaining(DEADLINE, DEADLINE_MS - 90_000), 90);
    });

    it("làm tròn xuống phần lẻ giây", () => {
      assert.equal(getSecondsRemaining(DEADLINE, DEADLINE_MS - 90_999), 90);
    });

    it("đúng hạn ⇒ 0", () => {
      assert.equal(getSecondsRemaining(DEADLINE, DEADLINE_MS), 0);
    });

    it("quá hạn ⇒ 0, không âm", () => {
      assert.equal(getSecondsRemaining(DEADLINE, DEADLINE_MS + 5_000), 0);
    });

    it("đọc cả dạng ISO không kèm múi giờ như giờ VN", () => {
      assert.equal(getSecondsRemaining("2026-11-30T10:30:00", DEADLINE_MS - 60_000), 60);
    });

    for (const [label, value] of [["null", null], ["undefined", undefined], ["rỗng", ""], ["không đọc được", "không phải ngày"]] as const) {
      it(`hạn ${label} ⇒ null`, () => {
        assert.equal(getSecondsRemaining(value, DEADLINE_MS), null);
      });
    }
  });

  describe("getStaffDeadlineLines / getCustomerPendingApprovalNotice", () => {
    it("PENDING_APPROVAL ⇒ dòng Hạn duyệt cọc theo giờ VN", () => {
      assert.deepEqual(
        getStaffDeadlineLines({ status: "PENDING_APPROVAL", approvalExpiresAt: DEADLINE, expiresAt: null }),
        [{ label: "Hạn duyệt cọc", value: "30/11/2026 10:30" }],
      );
    });

    it("thông báo cho khách nêu hạn duyệt và việc chưa bị trừ tiền", () => {
      assert.deepEqual(
        getCustomerPendingApprovalNotice({ status: "PENDING_APPROVAL", approvalExpiresAt: DEADLINE }),
        {
          title: "Đang chờ chi nhánh duyệt",
          message: "Chờ chi nhánh duyệt mức cọc, hạn 30/11/2026 10:30; bạn chưa bị trừ tiền.",
        },
      );
    });

    it("hạn duyệt đã qua ⇒ thông báo hết thời gian chờ duyệt, không bị trừ tiền", () => {
      const notice = getCustomerPendingApprovalNotice({ status: "PENDING_APPROVAL", approvalExpiresAt: DEADLINE }, true);
      assert.deepEqual(notice, { title: "Đã hết thời gian chờ duyệt", message: APPROVAL_EXPIRED_MESSAGE });
    });

    it("ghép với getSecondsRemaining lúc đúng hạn ⇒ báo hết hạn", () => {
      const expired = atInstant("2026-11-30T03:30:00Z", () => getSecondsRemaining(DEADLINE, Date.now()) === 0);
      assert.equal(getCustomerPendingApprovalNotice({ status: "PENDING_APPROVAL", approvalExpiresAt: DEADLINE }, expired)?.title, "Đã hết thời gian chờ duyệt");
    });
  });
});

describe("getApprovalCountdownText", () => {
  it("còn thời gian ⇒ mm:ss", () => {
    assert.equal(getApprovalCountdownText(1799), "29:59");
    assert.equal(getApprovalCountdownText(65), "01:05");
    assert.equal(getApprovalCountdownText(1), "00:01");
  });

  it("0 hoặc âm ⇒ câu hết hạn duyệt, không phải 'Đang chờ xử lý'", () => {
    assert.equal(getApprovalCountdownText(0), APPROVAL_EXPIRED_MESSAGE);
    assert.equal(getApprovalCountdownText(-3), APPROVAL_EXPIRED_MESSAGE);
    assert.equal(
      APPROVAL_EXPIRED_MESSAGE,
      "Đã hết thời gian chờ duyệt. Đơn sẽ được hủy tự động và bạn không bị trừ tiền.",
    );
  });
});

describe("shouldShowApprovalDeadline", () => {
  it("chỉ true khi đang PENDING_APPROVAL và có approvalExpiresAt", () => {
    assert.equal(shouldShowApprovalDeadline({ status: "PENDING_APPROVAL", approvalExpiresAt: DEADLINE }), true);
  });

  it("PENDING_APPROVAL nhưng không có hạn ⇒ false", () => {
    assert.equal(shouldShowApprovalDeadline({ status: "PENDING_APPROVAL", approvalExpiresAt: null }), false);
    assert.equal(shouldShowApprovalDeadline({ status: "PENDING_APPROVAL", approvalExpiresAt: "" }), false);
  });

  // BE giữ approvalExpiresAt sau khi duyệt / từ chối để tra cứu: không còn nghĩa là hạn duyệt.
  for (const status of ["PENDING", "CONFIRMED", "PAID_ONLINE", "CANCELLED", "CANCELLED_PENDING_REFUND", "COMPLETED"] as const) {
    it(`${status} còn giữ approvalExpiresAt ⇒ false`, () => {
      assert.equal(shouldShowApprovalDeadline({ status, approvalExpiresAt: DEADLINE }), false);
    });
  }
});

describe("getStaffDeadlineLines", () => {
  it("PENDING có expiresAt ⇒ dòng Hạn thanh toán cọc", () => {
    assert.deepEqual(
      getStaffDeadlineLines({ status: "PENDING", approvalExpiresAt: null, expiresAt: "30/11/2026 10:45:00" }),
      [{ label: "Hạn thanh toán cọc", value: "30/11/2026 10:45" }],
    );
  });

  it("PENDING đã qua duyệt (còn approvalExpiresAt cũ) ⇒ chỉ hạn thanh toán, không hạn duyệt", () => {
    assert.deepEqual(
      getStaffDeadlineLines({ status: "PENDING", approvalExpiresAt: DEADLINE, expiresAt: "30/11/2026 10:45:00" }),
      [{ label: "Hạn thanh toán cọc", value: "30/11/2026 10:45" }],
    );
  });

  it("PENDING không có expiresAt ⇒ rỗng", () => {
    assert.deepEqual(getStaffDeadlineLines({ status: "PENDING", approvalExpiresAt: null, expiresAt: null }), []);
    assert.deepEqual(getStaffDeadlineLines({ status: "PENDING", approvalExpiresAt: null }), []);
  });

  it("PENDING_APPROVAL không có approvalExpiresAt ⇒ rỗng", () => {
    assert.deepEqual(getStaffDeadlineLines({ status: "PENDING_APPROVAL", approvalExpiresAt: null, expiresAt: null }), []);
  });

  for (const status of ["CONFIRMED", "PAID_ONLINE", "IN_PROGRESS", "COMPLETED", "CANCELLED", "CANCELLED_REFUNDED", "NO_SHOW"] as const) {
    it(`${status} ⇒ rỗng dù còn giữ hạn cũ`, () => {
      assert.deepEqual(
        getStaffDeadlineLines({ status, approvalExpiresAt: DEADLINE, expiresAt: "30/11/2026 10:45:00" }),
        [],
      );
    });
  }
});

describe("getCustomerPendingApprovalNotice", () => {
  it("không có hạn ⇒ vẫn báo chờ duyệt, không nêu giờ", () => {
    assert.deepEqual(
      getCustomerPendingApprovalNotice({ status: "PENDING_APPROVAL", approvalExpiresAt: null }),
      { title: "Đang chờ chi nhánh duyệt", message: "Chờ chi nhánh duyệt mức cọc; bạn chưa bị trừ tiền." },
    );
  });

  for (const status of ["PENDING", "CONFIRMED", "PAID_ONLINE", "CANCELLED"] as const) {
    it(`${status} ⇒ null (kể cả còn approvalExpiresAt cũ)`, () => {
      assert.equal(getCustomerPendingApprovalNotice({ status, approvalExpiresAt: DEADLINE }), null);
      assert.equal(getCustomerPendingApprovalNotice({ status, approvalExpiresAt: DEADLINE }, true), null);
    });
  }
});

describe("EXPIRY_RELOAD_OFFSETS_MS", () => {
  it("tối đa 3 lần, lần đầu ngay lúc hết hạn", () => {
    assert.ok(EXPIRY_RELOAD_OFFSETS_MS.length <= 3);
    assert.equal(EXPIRY_RELOAD_OFFSETS_MS[0], 0);
  });

  it("tăng dần và trải qua ít nhất 70 giây (job hủy của BE chạy mỗi phút)", () => {
    for (let i = 1; i < EXPIRY_RELOAD_OFFSETS_MS.length; i++) {
      assert.ok(EXPIRY_RELOAD_OFFSETS_MS[i] > EXPIRY_RELOAD_OFFSETS_MS[i - 1]);
    }
    assert.ok(EXPIRY_RELOAD_OFFSETS_MS[EXPIRY_RELOAD_OFFSETS_MS.length - 1] >= 70_000);
  });
});
