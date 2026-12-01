import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { withRetry } from "@/src/features/customer/shared/utils/error-handling";

// F8: BE chỉ có mã FORBIDDEN cho lỗi quyền; lỗi quyền và lỗi dữ liệu là lỗi của người dùng, không thử lại.
const failWith = (code: string) => {
  let calls = 0;
  const fn = async () => {
    calls += 1;
    throw Object.assign(new Error(code), { code });
  };
  return { fn, calls: () => calls };
};

describe("withRetry (customer/shared)", () => {
  for (const code of ["VALIDATION_ERROR", "FORBIDDEN"]) {
    it(`${code} ⇒ ném ngay, không thử lại`, async () => {
      const { fn, calls } = failWith(code);
      await assert.rejects(withRetry(fn, 3, 0), { code });
      assert.equal(calls(), 1);
    });
  }

  it("lỗi khác (INTERNAL_ERROR) ⇒ thử lại đủ số lần", async () => {
    const { fn, calls } = failWith("INTERNAL_ERROR");
    await assert.rejects(withRetry(fn, 3, 0), { code: "INTERNAL_ERROR" });
    assert.equal(calls(), 3);
  });

  it("thành công ở lần sau ⇒ trả kết quả", async () => {
    let n = 0;
    const result = await withRetry(async () => {
      n += 1;
      if (n < 2) throw new Error("tạm thời");
      return "ok";
    }, 3, 0);
    assert.equal(result, "ok");
  });
});
