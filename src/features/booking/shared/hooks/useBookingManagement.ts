/**
 * Booking Management Hook
 * 
 * Main hook for managing bookings with filtering, pagination, and actions.
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import { useGlobalToast } from '@/src/shared/hooks/useGlobalToast';
import { AuthApiError } from '@/src/api/core/apiError';
import {
  fetchAllBookings,
  fetchBookingDashboardSummary,
  fetchBookingDetailsById,
  checkInBooking,
  checkoutBooking,
  completePaymentBooking,
  cancelBookingByStaff,
  confirmBookingRefund,
  fetchBookingById
} from '@/src/api/booking.api';
import type {
  BookingDto,
  BookingListQuery,
  BookingDashboardSummaryDto,
} from '@/src/features/booking/shared/types/booking.types';
import type { PaginatedData } from '@/src/shared/types/api.types';
import { resolveStaffActionError } from '../utils/bookingActionError';
import type { BookingTableFilters } from '../types/filter.types';
import { DEFAULT_TABLE_FILTERS } from '../types/filter.types';

export function useBookingManagement(initialBranchId?: string, enabled = true) {
  // Toast chung của app (GlobalToastLayer): toast cục bộ của useToast trước đây không được trang nào vẽ ra (F20).
  // Thao tác thành công không toast ở đây: BE đã gửi sự kiện SignalR (check-in, check-out / thu tiền, hủy, hoàn tiền)
  // cho nhóm chi nhánh, NotificationDispatcher toast câu có mã đơn; toast thêm sẽ ra hai toast cho một thao tác.
  const { showToast } = useGlobalToast();
  const [loading, setLoading] = useState(false);
  const [bookings, setBookings] = useState<PaginatedData<BookingDto>>({
    items: [],
    totalItems: 0,
    page: 1,
    pageSize: 20,
    totalPages: 0,
    hasNext: false,
    hasPrev: false,
  });
  const [summary, setSummary] = useState<BookingDashboardSummaryDto | null>(null);
  const [selectedBooking, setSelectedBooking] = useState<BookingDto | null>(null);
  const selectedBookingRef = useRef<BookingDto | null>(null);
  useEffect(() => {
    selectedBookingRef.current = selectedBooking;
  }, [selectedBooking]);

  const [drawerOpen, setDrawerOpen] = useState(false);

  // Table-specific filters
  const [tableFilters, setTableFilters] = useState<BookingTableFilters>({
    ...DEFAULT_TABLE_FILTERS,
  });

  // Shared branch filter
  const [branchId, setBranchId] = useState<string | undefined>(initialBranchId);

  // Load bookings
  const loadBookings = useCallback(async (signal?: AbortSignal) => {
    // No setLoading(true) here — background calls stay silent
    try {
      const apiFilters: BookingListQuery = { ...tableFilters, branchId };
      const data = await fetchAllBookings(apiFilters);

      // Abort guard — don't update state if the request was cancelled
      if (signal?.aborted) return;

      setBookings(data);
    } catch (error) {
      if (signal?.aborted) return; // also swallow abort errors
      showToast('error', 'Không tải được danh sách đơn đặt sân');
      console.error('Load bookings error:', error);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [tableFilters, branchId, showToast]);

  // Add a ref so patchBooking can read current items without a stale closure
  const bookingsRef = useRef(bookings);
  useEffect(() => {
    bookingsRef.current = bookings;
  }, [bookings]);

  // Load dashboard summary
  const loadSummary = useCallback(async () => {
    try {
      const data = await fetchBookingDashboardSummary({
        branchId,
      });
      setSummary(data);
    } catch (error) {
      console.error('Load summary error:', error);
    }
  }, [branchId]);
  const patchBooking = useCallback(async (bookingId: string) => {
    const isInCurrentPage = bookingsRef.current.items.some((b) => b.id === bookingId);

    if (!isInCurrentPage) {
      // New booking (or on a different page) — reload the list and summary
      await Promise.all([loadBookings(), loadSummary()]);
      return;
    }

    try {
      const updated = await fetchBookingById(bookingId);
      setBookings((prev) => {
        const idx = prev.items.findIndex((b) => b.id === bookingId);
        if (idx === -1) return prev;
        const newItems = [...prev.items];
        newItems[idx] = updated;
        return { ...prev, items: newItems };
      });
      if (selectedBookingRef.current?.id === bookingId) {
        setSelectedBooking(updated);
      }
      loadSummary();
    } catch (error) {
      console.error('[patchBooking] error:', error);
    }
  }, [loadBookings, loadSummary]); // add these two deps

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setLoading(true); // Only here — filter/branch changes show skeleton, direct calls don't
    loadBookings(controller.signal);
    return () => controller.abort();
  }, [loadBookings, enabled]);

  // Update table filters (resets pagination)
  const updateTableFilters = useCallback((newFilters: Partial<BookingTableFilters>) => {
    setTableFilters((prev) => {
      const hasPageChange = Object.prototype.hasOwnProperty.call(newFilters, 'page');

      return {
        ...prev,
        ...newFilters,
        page: hasPageChange ? newFilters.page ?? prev.page : 1,
      };
    });
  }, []);

  // Update branch filter (shared across tabs)
  const updateBranchId = useCallback((newBranchId?: string) => {
    setBranchId(newBranchId);
  }, []);

  // Open booking detail
  const openBookingDetail = useCallback(async (bookingId: string) => {
    try {
      const booking = await fetchBookingDetailsById(bookingId);
      setSelectedBooking(booking);
      setDrawerOpen(true);
    } catch (error) {
      showToast('error', 'Không tải được chi tiết đơn đặt sân');
      console.error('Load booking detail error:', error);
    }
  }, [showToast]);

  // Close drawer
  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    setSelectedBooking(null);
  }, []);

  // Check-in action
  const handleCheckIn = useCallback(async (bookingId: string) => {
    try {
      await checkInBooking(bookingId);
      await loadBookings();
      await loadSummary();
      if (selectedBooking?.id === bookingId) {
        await openBookingDetail(bookingId);
      }
    } catch (error) {
      if (error instanceof AuthApiError && (error.status === 409 || error.code === 'CONFLICT')) {
        showToast('error', `${error.message || 'Đơn đặt sân đã được xử lý bởi người khác'}, vui lòng tải lại.`);
        await loadBookings();
        await loadSummary();
        if (selectedBooking?.id === bookingId) {
          await openBookingDetail(bookingId);
        }
      } else if (error instanceof AuthApiError && (error.status === 400 || error.code === 'BAD_REQUEST')) {
        showToast('error', error.message || 'Không thể check-in đơn đặt sân này');
        await loadBookings();
        await loadSummary();
        if (selectedBooking?.id === bookingId) {
          await openBookingDetail(bookingId);
        }
      } else {
        const message = error instanceof AuthApiError ? error.message : 'Check-in thất bại';
        showToast('error', message);
      }
      console.error('Check-in error:', error);
    }
  }, [loadBookings, loadSummary, selectedBooking, openBookingDetail, showToast]);

  // Lỗi của thao tác nhân viên (F4): hiện message BE; đơn đã đổi trạng thái thì tải lại cho khớp (giống check-in)
  const handleStaffActionError = useCallback(
    async (error: unknown, bookingId: string, fallbackMessage: string) => {
      const { message, shouldReload, tone } = resolveStaffActionError(error, fallbackMessage);
      showToast(tone, message);
      if (shouldReload) {
        await loadBookings();
        await loadSummary();
        if (selectedBooking?.id === bookingId) {
          await openBookingDetail(bookingId);
        }
      }
    },
    [loadBookings, loadSummary, selectedBooking, openBookingDetail, showToast],
  );

  // Checkout action
  const handleCheckout = useCallback(async (bookingId: string) => {
    try {
      await checkoutBooking(bookingId);
      await loadBookings();
      await loadSummary();
      if (selectedBooking?.id === bookingId) {
        await openBookingDetail(bookingId);
      }
    } catch (error) {
      await handleStaffActionError(error, bookingId, 'Checkout thất bại');
      console.error('Checkout error:', error);
    }
  }, [loadBookings, loadSummary, selectedBooking, openBookingDetail, handleStaffActionError]);

  // Cancel action
  const handleCancel = useCallback(async (bookingId: string) => {
    try {
      await cancelBookingByStaff(bookingId);
      await loadBookings();
      await loadSummary();
      if (selectedBooking?.id === bookingId) {
        await openBookingDetail(bookingId);
      }
    } catch (error) {
      await handleStaffActionError(error, bookingId, 'Hủy đơn đặt thất bại');
      console.error('Cancel error:', error);
    }
  }, [loadBookings, loadSummary, selectedBooking, openBookingDetail, handleStaffActionError]);

  // Confirm refund action. Trả true khi thành công, false khi thất bại (đã toast + tải lại):
  // RefundConfirmDrawer cần biết kết quả để không coi lần thua 409 là đã hoàn xong.
  const handleConfirmRefund = useCallback(async (bookingId: string): Promise<boolean> => {
    try {
      await confirmBookingRefund(bookingId);
      await loadBookings();
      await loadSummary();
      if (selectedBooking?.id === bookingId) {
        await openBookingDetail(bookingId);
      }
      return true;
    } catch (error) {
      await handleStaffActionError(error, bookingId, 'Xác nhận hoàn tiền thất bại');
      console.error('Confirm refund error:', error);
      return false;
    }
  }, [loadBookings, loadSummary, selectedBooking, openBookingDetail, handleStaffActionError]);

  // Complete payment action
  const handleCompletePayment = useCallback(async (bookingId: string) => {
    try {
      await completePaymentBooking(bookingId);
      await loadBookings();
      await loadSummary();
      if (selectedBooking?.id === bookingId) {
        await openBookingDetail(bookingId);
      }
    } catch (error) {
      await handleStaffActionError(error, bookingId, 'Thanh toán thất bại');
      console.error('Complete payment error:', error);
    }
  }, [loadBookings, loadSummary, selectedBooking, openBookingDetail, handleStaffActionError]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  return {
    bookings,
    summary,
    loading,
    tableFilters,
    branchId,
    updateTableFilters,
    updateBranchId,
    selectedBooking,
    drawerOpen,
    openBookingDetail,
    closeDrawer,
    handleCheckIn,
    handleCheckout,
    handleCompletePayment,
    handleCancel,
    handleConfirmRefund,
    refresh: useCallback(async () => {
      await Promise.all([loadBookings(), loadSummary()]);
    }, [loadBookings, loadSummary]),
    showToast,
    patchBooking,
  };
}
