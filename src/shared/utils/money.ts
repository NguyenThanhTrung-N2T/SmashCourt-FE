/**
 * Tiền VND (P6-62): mọi số tiền là số đồng nguyên, nửa đồng làm tròn lên, khớp BE `Helpers/MoneyHelper.RoundVnd`
 * (`Math.Round(x, 0, MidpointRounding.AwayFromZero)` trên `decimal`). Số FE tự tính để xem trước (giảm giá, tiền hoàn)
 * phải đi qua hai hàm này để trùng đồng với số BE ghi vào hóa đơn.
 */

/** Làm tròn về đồng nguyên, nửa đồng làm tròn ra xa số 0 (như `MidpointRounding.AwayFromZero`). */
export function roundVnd(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  const rounded = Math.round(Math.abs(amount));
  return amount < 0 ? -rounded : rounded;
}

/**
 * `amount × percent / 100`, chưa làm tròn (để áp trần giảm giá trước khi làm tròn như BE).
 * Phần trăm của BE có tối đa 2 chữ số thập phân (`numeric(5,2)`), nên tính bằng phần vạn nguyên thay cho số thực:
 * `10500 * 4.1` trong JS là 43049,999… ⇒ `Math.round` ra 430 trong khi BE (decimal) ra 430,5 ⇒ 431.
 */
export function percentOf(amount: number, percent: number): number {
  return (amount * Math.round(percent * 100)) / 10000;
}
