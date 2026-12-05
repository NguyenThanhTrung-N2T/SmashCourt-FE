// Dọn sau lượt E2E (plan F17 Mục 2): hủy / từ chối đơn còn mở của khách và chi nhánh thử bằng API (đi đúng nghiệp vụ của BE:
// nhả slot, ghi lý do; đơn đã chơi xong chờ thu tiền thì hoàn tất thanh toán như nhân viên ở quầy, vì BE không cho hủy), rồi khóa mọi tài khoản `e2e-*`, chuyển chi nhánh thử và khuyến mãi thử về INACTIVE để khách thật không thấy.
// Hủy bằng quyền chủ (`STAFF_CANCELLED`) nên không cộng vào lịch sử của khách. Chạy lại nhiều lần không lỗi.
import { apiLogin, BeApiError, cancelAsStaff, completePayment, rejectApproval } from "../helpers/api";
import { query } from "../helpers/db";
import { hasRun, loadRun } from "./env";

const OPEN_STATUSES = ["PENDING", "PENDING_APPROVAL", "CONFIRMED", "PAID_ONLINE", "PENDING_PAYMENT"];

export interface CleanupSummary {
  cancelled: number;
  rejected: number;
  /** Đơn `PENDING_PAYMENT` (đã chơi xong, còn tiền phải thu) được hoàn tất thanh toán */
  completed: number;
  /** Đơn không hủy được (ví dụ đang chơi `IN_PROGRESS`): mã + lý do, để người chạy xử lý tay */
  skipped: string[];
}

export async function cleanup(): Promise<CleanupSummary> {
  const summary: CleanupSummary = { cancelled: 0, rejected: 0, completed: 0, skipped: [] };
  if (!hasRun()) return summary;
  const run = loadRun();

  const open = await query<{ id: string; booking_code: string; status: string }>(
    `select b.id, b.booking_code, b.status::text as status
       from bookings b left join users u on u.id = b.customer_id
      where (b.branch_id = any($1) or u.email ilike 'e2e-%@smashcourt.test')
        and b.status::text = any($2)
      order by b.created_at`,
    [[run.branches.A.id, run.branches.B.id], [...OPEN_STATUSES, "IN_PROGRESS"]],
  );

  if (open.length > 0) {
    const owner = apiLogin("OWNER-1");
    for (const booking of open) {
      try {
        if (booking.status === "PENDING_APPROVAL") {
          await rejectApproval(owner, booking.id);
          summary.rejected++;
        } else if (booking.status === "PENDING_PAYMENT") {
          await completePayment(owner, booking.id);
          summary.completed++;
        } else if (booking.status === "IN_PROGRESS") {
          summary.skipped.push(`${booking.booking_code}: đang chơi, cần check-out tay`);
        } else {
          await cancelAsStaff(owner, booking.id);
          summary.cancelled++;
        }
      } catch (error) {
        // Đơn vừa đổi trạng thái (job hết hạn chạy cùng lúc) thì bỏ qua, các lỗi khác ghi lại
        const reason = error instanceof BeApiError ? `${error.status} ${error.code ?? ""}`.trim() : String(error);
        summary.skipped.push(`${booking.booking_code} (${booking.status}): ${reason}`);
      }
    }
  }

  await query(
    `update users set status = 'INACTIVE', lock_reason = 'E2E: khóa sau lượt kiểm thử', updated_at = now()
      where email ilike 'e2e-%@smashcourt.test' and status <> 'INACTIVE'`,
  );
  await query(`update branches set status = 'INACTIVE', updated_at = now() where id = any($1)`, [[run.branches.A.id, run.branches.B.id]]);
  await query(`update promotions set status = 'INACTIVE', updated_at = now() where id = $1`, [run.promotionId]);
  return summary;
}
