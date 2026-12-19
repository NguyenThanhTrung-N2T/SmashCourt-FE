import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { depositPercentText, vnWeekdayDate } from "@/e2e/helpers/slots";
import { formatDepositPercent } from "@/src/features/booking/shared/utils/bookingStatus";

describe("depositPercentText (nhãn % cọc kỳ vọng của E2E)", () => {
  it("định dạng như FE: dấu phẩy thập phân, cách trước %", () => {
    assert.equal(depositPercentText(0.5), "50 %");
    assert.equal(depositPercentText(0.3), "30 %");
    assert.equal(depositPercentText(1), "100 %");
    assert.equal(depositPercentText(0.7986), "79,86 %");
    assert.equal(depositPercentText(0.0715), "7,15 %");
  });

  it("trùng formatDepositPercent của FE trên các mức cọc thường gặp", () => {
    for (const rate of [0, 0.05, 0.3, 0.5, 0.5333, 0.7986, 1]) {
      assert.equal(depositPercentText(rate), formatDepositPercent(rate), String(rate));
    }
  });
});

describe("vnWeekdayDate (ngày thường cho slot xa của nhóm R)", () => {
  // 16/12/2026 là thứ Tư; 23 ngày sau là thứ Sáu 08/01/2027
  const wednesdayNight = new Date("2026-12-16T16:30:00Z"); // 23:30 giờ VN

  it("ngày thường thì giữ nguyên", () => {
    assert.equal(vnWeekdayDate(23, wednesdayNight), "2027-01-08");
    assert.equal(vnWeekdayDate(0, wednesdayNight), "2026-12-16");
  });

  it("thứ Bảy / Chủ nhật thì lùi sang thứ Hai", () => {
    assert.equal(vnWeekdayDate(24, wednesdayNight), "2027-01-11");
    assert.equal(vnWeekdayDate(25, wednesdayNight), "2027-01-11");
  });

  it("tính theo ngày giờ VN, không theo giờ máy (17:30 UTC đã là ngày hôm sau ở VN)", () => {
    assert.equal(vnWeekdayDate(0, new Date("2026-12-18T17:30:00Z")), "2026-12-21");
  });
});
