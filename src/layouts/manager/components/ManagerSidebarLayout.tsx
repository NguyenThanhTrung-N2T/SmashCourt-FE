"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useState, useEffect } from "react";

import { authLogout } from "@/src/api/auth.api";
import { useGlobalToast } from "@/src/shared/hooks/useGlobalToast";
import {
    broadcastLogoutSync,
    clearAuthSession,
    getAuthUser,
    type AuthUserSession,
} from "@/src/features/auth/session/sessionStore";
import { RealtimeProviders } from "@/src/contexts/RealtimeProviders";
import { NotificationDrawer } from "@/src/features/notifications/components/NotificationDrawer";

import ManagerSidebar from "./ManagerSidebar";
import { usePendingApprovalCount } from "@/src/features/booking-approval/shared/hooks/usePendingApprovalCount";
import ManagerHeader from "./ManagerHeader";

type Props = {
    user: AuthUserSession;
    children: ReactNode;
    /** Branch name shown in the sidebar and header */
    branchName?: string;
};

function ManagerSidebarLayoutInner({ user: initialUser, children, branchName }: Props) {
    const router = useRouter();
    const [loggingOut, setLoggingOut] = useState(false);
    const [redirecting, setRedirecting] = useState(false);
    const { showToast } = useGlobalToast();
    const [mobileOpen, setMobileOpen] = useState(false);
    const [notifOpen, setNotifOpen] = useState(false);
    // Badge số đơn chờ duyệt cọc trên menu (F10)
    const pendingApprovalCount = usePendingApprovalCount();
    const [user, setUser] = useState<AuthUserSession>(initialUser);

    useEffect(() => {
        const handleStorageChange = () => {
            const updatedUser = getAuthUser();
            if (updatedUser) setUser(updatedUser);
        };
        window.addEventListener("storage", handleStorageChange);
        const interval = setInterval(handleStorageChange, 1000);
        return () => {
            window.removeEventListener("storage", handleStorageChange);
            clearInterval(interval);
        };
    }, []);

    async function onLogout() {
        try {
            setLoggingOut(true);
            await authLogout();
        } catch {
            setLoggingOut(false);
            return;
        }
        broadcastLogoutSync();
        clearAuthSession();
        setRedirecting(true);
        showToast("success", "Đăng xuất thành công");
        window.setTimeout(() => {
            router.push("/auth/login");
        }, 1200);
    }

    void redirecting; // used to prevent stale state warning

    return (
        <div className="h-screen w-full overflow-hidden flex font-sans text-foreground bg-[var(--page-bg)] transition-colors duration-300">
            <ManagerSidebar
                isLoggingOut={loggingOut}
                onLogout={onLogout}
                mobileOpen={mobileOpen}
                onMobileClose={() => setMobileOpen(false)}
                branchName={branchName}
                badgeCounts={{ "/manager/booking-approvals": pendingApprovalCount }}
            />

            <div className="flex-1 flex flex-col min-w-0 p-4 gap-0">
                <ManagerHeader
                    user={user}
                    branchName={branchName}
                    onMenuToggle={() => setMobileOpen(true)}
                    onLogout={onLogout}
                    isLoggingOut={loggingOut}
                    onOpenNotifications={() => setNotifOpen(true)}
                />

                <main className="flex-1 min-w-0 overflow-y-auto scrollbar-none">
                    {children}
                </main>
            </div>

            <NotificationDrawer
                open={notifOpen}
                onClose={() => setNotifOpen(false)}
            />
        </div>
    );
}

export default function ManagerSidebarLayout(props: Props) {
    return (
        <RealtimeProviders>
            <ManagerSidebarLayoutInner {...props} />
        </RealtimeProviders>
    );
}
