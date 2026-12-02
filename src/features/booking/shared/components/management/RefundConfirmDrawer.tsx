"use client";

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, CheckCircle, User, Phone } from '@phosphor-icons/react';
import { Button, ConfirmationDialog } from '@/src/shared/components/ui';
import { fetchAllBookings } from '@/src/api/booking.api';
import { BookingStatus } from '../../types/booking.types';
import type { BookingDto } from '../../types/booking.types';
import { formatCurrency, getRefundDisplay } from '../../utils/bookingStatus';
import { formatDate } from '@/src/shared/utils/date';

interface RefundConfirmDrawerProps {
    isOpen: boolean;
    branchId?: string;
    onClose: () => void;
    /** true = đã xác nhận hoàn; false = thất bại (hook đã toast lý do). */
    onConfirmRefund: (bookingId: string) => Promise<boolean>;
}

export function RefundConfirmDrawer({ isOpen, branchId, onClose, onConfirmRefund }: RefundConfirmDrawerProps) {
    const [mounted, setMounted] = useState(false);
    const [items, setItems] = useState<BookingDto[]>([]);
    const [loading, setLoading] = useState(false);
    const [confirm, setConfirm] = useState<{ isOpen: boolean; bookingId?: string; bookingCode?: string; amount?: number }>({ isOpen: false });

    useEffect(() => {
        setMounted(true);
        return () => setMounted(false);
    }, []);

    useEffect(() => {
        if (isOpen) {
            loadPendingRefunds();
        }
    }, [isOpen, branchId]);

    async function loadPendingRefunds() {
        setLoading(true);
        try {
            // Fetch pending refund bookings (status = CANCELLED_PENDING_REFUND)
            const data = await fetchAllBookings({ status: BookingStatus.CANCELLED_PENDING_REFUND, branchId, page: 1, pageSize: 50 });
            setItems(data.items || []);
        } catch (error) {
            console.error('Failed to load pending refunds', error);
        } finally {
            setLoading(false);
        }
    }

    const handleRequestConfirm = (bookingId?: string, bookingCode?: string, amount?: number) => {
        setConfirm({ isOpen: true, bookingId, bookingCode, amount });
    };

    const handleConfirm = async (reason?: string) => {
        const bookingId = confirm.bookingId;
        setConfirm({ isOpen: false });
        if (!bookingId) return;
        try {
            const confirmed = await onConfirmRefund(bookingId);
            // Thành công hay thất bại đều tải lại danh sách để khớp DB (đơn thua 409 đã được người khác xử lý sẽ biến mất)
            await loadPendingRefunds();
            if (!confirmed) {
                console.warn('Confirm refund was not completed for booking', bookingId);
            }
        } catch (error) {
            console.error('Confirm refund failed', error);
        }
    };

    if (!isOpen || !mounted) return null;

    return createPortal(
        <>
            <div className="fixed inset-0 bg-slate-900/70 z-50" onClick={onClose} />

            <div className="fixed right-0 top-0 bottom-0 w-full max-w-2xl bg-surface-2 shadow-2xl z-55 animate-slide-in-right overflow-y-auto custom-scrollbar">
                <div className="sticky top-0 bg-linear-to-r from-[#1B5E38] to-[#2A9D5C] px-6 py-5 flex items-center justify-between z-10">
                    <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-white/70">Chờ hoàn tiền</p>
                        <h2 className="text-lg font-bold text-white">{items.length} đơn cần xác nhận</h2>
                    </div>
                    <button
                        onClick={onClose}
                        className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/20 text-white transition-all hover:bg-white/30 active:scale-95"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>

                <div className="p-6 space-y-4">
                    {loading && (
                        <div className="space-y-3">
                            {[...Array(4)].map((_, i) => (
                                <div key={i} className="h-16 bg-surface-1 rounded-lg animate-pulse" />
                            ))}
                        </div>
                    )}

                    {!loading && items.length === 0 && (
                        <div className="text-center py-12">
                            <p className="text-sm text-muted">Không có đơn nào đang chờ hoàn tiền.</p>
                        </div>
                    )}

                    {!loading && items.length > 0 && (
                        <div className="space-y-3">
                            {items.map((booking) => {
                                const id = booking.id || '';
                                const total = booking.finalTotal ?? 0;
                                // F1: "Cần hoàn" là phần đang chờ xác nhận, không phải tổng mọi khoản hoàn của đơn
                                const refund = getRefundDisplay(booking);
                                return (
                                    <div key={id} className="flex items-center justify-between bg-surface-1 rounded-lg p-4">
                                        <div className="flex-1">
                                            <div className="flex items-center gap-3">
                                                <div className="rounded-full bg-surface-2 h-9 w-9 flex items-center justify-center text-muted">
                                                    <User className="h-4 w-4" />
                                                </div>
                                                <div>
                                                    <p className="text-sm font-bold text-foreground">{booking.bookingCode || id}</p>
                                                    <p className="text-xs text-muted">{booking.customerName || booking.guestName || 'Khách'} • {formatDate(booking.bookingDate)}</p>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-4">
                                            <div className="text-right">
                                                <p className="text-xs text-muted mb-1">Tổng tiền</p>
                                                <p className="text-sm font-bold text-foreground">{formatCurrency(total)}</p>
                                                <p className="text-xs text-orange-500 font-semibold mt-1">Cần hoàn: {formatCurrency(refund.pending)}</p>
                                                {refund.completed > 0 && (
                                                    <p className="text-xs text-muted mt-0.5">Đã hoàn trước đó: {formatCurrency(refund.completed)}</p>
                                                )}
                                            </div>
                                            <Button variant="secondary" onClick={() => handleRequestConfirm(id, booking.bookingCode, refund.pending)}>
                                                <CheckCircle className="h-4 w-4" />
                                                Xác nhận
                                            </Button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>

            <ConfirmationDialog
                isOpen={confirm.isOpen}
                title="Xác nhận hoàn tiền"
                message={`Xác nhận đã hoàn ${formatCurrency(confirm.amount ?? 0)} bằng tiền mặt cho đơn ${confirm.bookingCode || ''}?`}
                onConfirm={handleConfirm}
                onCancel={() => setConfirm({ isOpen: false })}
            />
        </>,
        document.body,
    );
}
