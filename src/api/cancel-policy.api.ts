import { authProtectedFetch } from "@/src/api/auth.api";
import { authFetch } from "@/src/api/core";
import { sortCancelPolicies } from "@/src/features/policy/utils/cancellationPolicy";
import type {
  CancelPolicy,
  SaveCancelPolicyRequest,
} from "@/src/features/policy/shared/types/cancel-policy.types";

/**
 * GET /api/cancel-policies
 * Lấy các mốc chính sách hủy (công khai), sắp theo số giờ giảm dần.
 * Đi qua client chung để có header bỏ trang cảnh báo của ngrok: gọi `fetch` thẳng thì ngrok trả trang HTML
 * không có header CORS, trình duyệt chặn và mọi màn chính sách hủy không tải được (E2E-16, P6-76).
 */
export async function fetchCancelPolicies() {
  const response = await authFetch<CancelPolicy[]>("/api/cancel-policies", {
    method: "GET",
  });

  return sortCancelPolicies(response.data ?? []);
}

export async function createCancelPolicy(dto: SaveCancelPolicyRequest) {
  const response = await authProtectedFetch<CancelPolicy>("/api/cancel-policies", {
    method: "POST",
    body: dto,
  });

  if (!response.data) {
    throw new Error("Không thể tạo mốc chính sách hủy.");
  }

  return response.data;
}

export async function updateCancelPolicy(
  id: string,
  dto: SaveCancelPolicyRequest,
) {
  const response = await authProtectedFetch<CancelPolicy>(
    `/api/cancel-policies/${id}`,
    {
      method: "PUT",
      body: dto,
    },
  );

  if (!response.data) {
    throw new Error("Không thể cập nhật mốc chính sách hủy.");
  }

  return response.data;
}

export async function deleteCancelPolicy(id: string) {
  await authProtectedFetch<null>(`/api/cancel-policies/${id}`, {
    method: "DELETE",
  });
}
