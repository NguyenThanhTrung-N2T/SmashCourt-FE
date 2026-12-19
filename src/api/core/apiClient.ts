/**
 * API Client
 * 
 * Core HTTP client for making API requests with authentication support.
 */

import {
  clearAuthSession,
  getAccessToken,
  getAuthUser,
  setAccessToken,
} from "@/src/features/auth/session/sessionStore";

import type { AuthApiSuccess } from "@/src/shared/types/api.types";
import type { ApiErrorPayload } from "@/src/shared/types/api.types";

import { AuthApiError, buildExpiredSessionError, isSessionEndedError } from "./apiError";
import {
  parsePayload,
  normalizeSuccessPayload,
  extractErrorCode,
  extractValidationErrors,
  resolveAuthErrorMessage,
} from "./apiParser";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL;

let refreshPromise: Promise<string> | null = null;

/**
 * Assert API base URL is configured
 */
function assertApiBaseUrl(): void {
  if (!API_BASE_URL) {
    // Người dùng chỉ thấy câu chung; tên biến cấu hình nằm ở cause để lập trình viên dò lỗi
    throw new Error("Hệ thống đang tạm gián đoạn. Vui lòng thử lại sau.", {
      cause: "Thiếu biến môi trường NEXT_PUBLIC_API_BASE_URL",
    });
  }
}

/**
 * Build full URL from path
 */
export function toUrl(path: string): string {
  assertApiBaseUrl();
  const base = API_BASE_URL!.replace(/\/$/, "");
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${base}${p}`;
}

/**
 * Make authenticated API request
 */
export async function authFetch<T>(
  path: string,
  options: {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    body?: unknown;
    headers?: HeadersInit;
  },
): Promise<AuthApiSuccess<T>> {
  const url = toUrl(path);
  const headers = new Headers(options.headers);
  if (!headers.has("ngrok-skip-browser-warning")) {
    headers.set("ngrok-skip-browser-warning", "true");
  }

  if (options.method !== "GET" && options.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(url, {
    method: options.method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    credentials: "include",
  });

  const payload = await parsePayload<ApiErrorPayload & T>(res);
  const normalizedErrorPayload = payload as ApiErrorPayload | null;

  if (!res.ok) {
    throw new AuthApiError(
      resolveAuthErrorMessage(res.status, normalizedErrorPayload),
      {
        status: res.status,
        code: extractErrorCode(normalizedErrorPayload),
        errors: extractValidationErrors(normalizedErrorPayload),
        payload: normalizedErrorPayload,
      },
    );
  }

  return normalizeSuccessPayload(payload as T | null);
}

/**
 * POST /api/auth/refresh — đổi refresh token (cookie HTTP-only) lấy access token mới.
 * Một lời gọi dùng chung cho mọi nơi đang chờ (F22): BE xoay refresh token mỗi lần đổi, hai lời gọi song song
 * cùng một cookie thì lời gọi sau nhận 401 TOKEN_INVALID và người dùng bị đăng xuất khi tải lại trang.
 * Lỗi ⇒ ném lại lỗi; chỉ xóa phiên khi BE báo phiên đã hết (`isSessionEndedError`), lỗi mạng / 429 / 5xx thì giữ phiên.
 */
export async function refreshAccessToken(): Promise<string> {
  if (!refreshPromise) {
    refreshPromise = authFetch<{ accessToken: string }>("/api/auth/refresh", {
      method: "POST",
    })
      .then((response) => {
        const accessToken = response.data?.accessToken;
        if (!accessToken) {
          throw buildExpiredSessionError();
        }
        setAccessToken(accessToken);
        return accessToken;
      })
      .catch((err) => {
        if (isSessionEndedError(err)) {
          clearAuthSession();
        }
        throw err;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
}

/**
 * Make protected API request with automatic token refresh
 */
export async function authProtectedFetch<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    body?: unknown;
    headers?: HeadersInit;
  } = {},
): Promise<AuthApiSuccess<T>> {
  const request = (accessToken: string) =>
    authFetch<T>(path, {
      method: options.method ?? "GET",
      body: options.body,
      headers: (() => {
        const headers = new Headers(options.headers);
        headers.set("Authorization", `Bearer ${accessToken}`);
        return headers;
      })(),
    });

  let currentAccessToken = getAccessToken();

  if (!currentAccessToken) {
    const user = getAuthUser();
    if (!user) {
      throw buildExpiredSessionError();
    }

    // Hết phiên thì refreshAccessToken đã xóa phiên; lỗi mạng được ném nguyên vẹn, không giả làm "hết phiên"
    currentAccessToken = await refreshAccessToken();
  }

  try {
    return await request(currentAccessToken);
  } catch (err) {
    if (!(err instanceof AuthApiError) || err.status !== 401) {
      throw err;
    }

    const refreshedAccessToken = await refreshAccessToken();
    return await request(refreshedAccessToken);
  }
}
