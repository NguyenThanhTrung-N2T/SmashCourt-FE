"use client";

import { useCallback, useEffect, useState, ReactNode } from "react";
import { useRouter } from "next/navigation";
import { WifiSlash } from "@phosphor-icons/react";
import {
    getAccessToken,
    getAuthUser,
    clearAuthSession,
    setAccessToken,
    type AuthUserSession
} from "../session/sessionStore";
import { authRefresh } from "@/src/api/auth.api";
import { isSessionEndedError } from "@/src/api/core/apiError";
import { Button } from "@/src/shared/components/ui/Button";

interface RoleGuardProps {
    children: (user: AuthUserSession) => ReactNode; // We use a function as children (Render Prop)
    allowedRole: string;
}

export function RoleGuard({ children, allowedRole }: RoleGuardProps) {
    const router = useRouter();
    const [user, setUser] = useState<AuthUserSession | null>(null);
    const [isReady, setIsReady] = useState(false);
    // Lỗi tạm thời khi đổi refresh token (mất mạng, 429, 5xx): giữ phiên, cho thử lại thay vì đăng xuất
    const [isOffline, setIsOffline] = useState(false);
    const [attempt, setAttempt] = useState(0);

    const retry = useCallback(() => {
        setIsOffline(false);
        setAttempt((n) => n + 1);
    }, []);

    // Có mạng trở lại thì tự thử lại
    useEffect(() => {
        if (!isOffline) return;
        window.addEventListener("online", retry);
        return () => window.removeEventListener("online", retry);
    }, [isOffline, retry]);

    useEffect(() => {
        let isMounted = true;

        async function checkAuth() {
            try {
                // Now it's safe to call these because we are inside useEffect (Browser only)
                const token = getAccessToken();
                const initialUser = getAuthUser();

                if (!initialUser) {
                    // Trap #3: If returning from payment gateway with vnp_* query params, preserve them
                    if (typeof window !== "undefined" && window.location.search.includes("vnp_")) {
                        const returnUrl = encodeURIComponent(window.location.pathname + window.location.search);
                        router.replace(`/auth/login?returnUrl=${returnUrl}`);
                        return;
                    }
                    router.replace("/auth/login");
                    return;
                }

                // 1. Valid session exists
                if (token) {
                    if (initialUser.role.toUpperCase() !== allowedRole.toUpperCase()) {
                        router.replace("/");
                        return;
                    }
                    if (isMounted) {
                        setUser(initialUser);
                        setIsReady(true);
                    }
                    return;
                }

                // 2. Token expired - Try Refresh
                const data = await authRefresh();
                setAccessToken(data.accessToken);
                const refreshedUser = getAuthUser();

                if (!refreshedUser) {
                    clearAuthSession();
                    router.replace("/auth/login");
                    return;
                }

                // Phiên hợp lệ nhưng trang thuộc vai trò khác: về trang chủ (tự chuyển tới trang của vai trò mình) như nhánh còn token,
                // không đăng xuất — quyền vẫn do BE chặn (403)
                if (refreshedUser.role.toUpperCase() !== allowedRole.toUpperCase()) {
                    router.replace("/");
                    return;
                }

                if (isMounted) {
                    setUser(refreshedUser);
                    setIsReady(true);
                }
            } catch (err) {
                // Chỉ BE báo phiên đã hết (401) mới đăng xuất; lỗi mạng / 429 / 5xx giữ phiên để thử lại
                if (isSessionEndedError(err)) {
                    clearAuthSession();
                    router.replace("/auth/login");
                    return;
                }
                console.error("Auth Guard Error:", err);
                if (isMounted) setIsOffline(true);
            }
        }

        checkAuth();
        return () => { isMounted = false; };
    }, [allowedRole, router, attempt]);

    if (isOffline) {
        return (
            <div className="flex min-h-screen flex-col items-center justify-center bg-background px-4">
                <div className="flex max-w-sm flex-col items-center gap-4 text-center">
                    <div className="flex h-16 w-16 items-center justify-center rounded-full bg-surface-2 text-muted">
                        <WifiSlash className="h-8 w-8" />
                    </div>
                    <h3 className="text-lg font-black tracking-tight text-foreground">
                        Không kết nối được máy chủ
                    </h3>
                    <p className="text-sm text-muted">
                        Bạn vẫn đang đăng nhập. Kiểm tra kết nối mạng rồi thử lại, trang sẽ tự tải lại khi có mạng.
                    </p>
                    <Button onClick={retry}>Thử lại</Button>
                </div>
            </div>
        );
    }

    if (!isReady || !user) {
        return (
            <div className="flex min-h-screen flex-col items-center justify-center bg-background">
                <div className="flex flex-col items-center gap-6">
                    <div className="relative flex items-center justify-center">
                        {/* Outer pulsating ring */}
                        <div className="absolute h-20 w-20 animate-ping rounded-full bg-primary/20" />
                        {/* Main spinning ring */}
                        <div className="relative h-16 w-16 animate-spin rounded-full border-[3px] border-surface-2 border-t-primary" />
                        {/* Inner core */}
                        <div className="absolute h-5 w-5 rounded-full bg-primary shadow-[0_0_15px_rgba(var(--primary),0.5)]" />
                    </div>
                    <div className="flex flex-col items-center gap-1.5">
                        <h3 className="text-lg font-black tracking-tight text-foreground">
                            SmashCourt
                        </h3>
                        <p className="text-xs font-bold tracking-[0.2em] text-muted uppercase animate-pulse">
                            Đang xác thực...
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    // Pass the verified user to the layout
    return <>{children(user)}</>;
}