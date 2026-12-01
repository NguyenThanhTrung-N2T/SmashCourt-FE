/**
 * useRetryPayment Hook
 * 
 * Hook for retrying payment on PENDING bookings.
 * Handles error codes per contract §3.3 & §5 (V5).
 */

import { useState, useCallback } from "react";
import { retryBookingPayment } from "@/src/api/payment.api";
import {
  resolveRetryPaymentError,
  type RetryPaymentErrorResolution,
} from "../utils/retryPayment";
import type { RetryPaymentResponseDto } from "../../shared/types/payment.types";

// Hàm thuần nằm ở utils/retryPayment.ts (test được không cần React); re-export để chỗ gọi cũ vẫn import từ hook.
export { resolveRetryPaymentError };
export type { RetryPaymentErrorResolution };

export function useRetryPayment() {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorMeta, setErrorMeta] = useState<RetryPaymentErrorResolution | null>(null);

  const retryPayment = useCallback(
    async (bookingId: string): Promise<RetryPaymentResponseDto | null> => {
      setIsLoading(true);
      setError(null);
      setErrorMeta(null);

      try {
        const result = await retryBookingPayment(bookingId);
        return result;
      } catch (err) {
        const resolution = resolveRetryPaymentError(err);
        setError(resolution.message);
        setErrorMeta(resolution);
        return null;
      } finally {
        setIsLoading(false);
      }
    },
    []
  );

  const clearError = useCallback(() => {
    setError(null);
    setErrorMeta(null);
  }, []);

  return {
    retryPayment,
    isLoading,
    error,
    errorMeta,
    clearError,
  };
}
