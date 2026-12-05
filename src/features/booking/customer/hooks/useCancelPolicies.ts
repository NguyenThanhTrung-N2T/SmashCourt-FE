/**
 * useCancelPolicies Hook
 * 
 * Hook for fetching cancellation policies.
 */

"use client";

import { useState, useEffect } from "react";
import { fetchCancelPolicies } from "@/src/api/cancel-policy.api";
import type { CancelPolicy } from "@/src/features/policy/shared/types/cancel-policy.types";

interface UseCancelPoliciesResult {
  policies: CancelPolicy[];
  isLoading: boolean;
  error: string | null;
}

export function useCancelPolicies(): UseCancelPoliciesResult {
  const [policies, setPolicies] = useState<CancelPolicy[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const loadPolicies = async () => {
      try {
        setIsLoading(true);
        setError(null);
        const data = await fetchCancelPolicies();
        setPolicies(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Không thể tải chính sách hủy");
        // Không tự điền mốc mặc định: mốc đoán sai làm khách thấy số hoàn khác số BE sẽ hoàn (E2E-16, P6-76).
        // Danh sách rỗng ⇒ màn hủy báo không xem trước được, số hoàn thực tế theo chính sách hiện hành của chi nhánh
        setPolicies([]);
      } finally {
        setIsLoading(false);
      }
    };

    loadPolicies();
  }, []);

  return {
    policies,
    isLoading,
    error,
  };
}
