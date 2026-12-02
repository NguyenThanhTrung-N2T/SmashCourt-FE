/**
 * Authentication API
 * 
 * All authentication-related API endpoints.
 */

import type {
  RegisterRequest,
  VerifyEmailRequest,
  ResendOtpRequest,
  LoginRequest,
  AuthUser,
  Login2faRequest,
  ChangePasswordWithTempTokenRequest,
  ForgotPasswordRequest,
  VerifyForgotPasswordOtpRequest,
  ResetPasswordRequest,
  GoogleCallbackRequest,
  Verify2FASettingRequest
} from "@/src/shared/types/auth.types";

// Import from core modules
import {
  AuthApiError,
  hasAuthErrorCode,
  getAuthFieldError,
  authFetch,
  authProtectedFetch,
  refreshAccessToken,
  withResponseMeta,
} from "./core";

// Re-export utilities for backward compatibility
export { AuthApiError, hasAuthErrorCode, getAuthFieldError, authProtectedFetch };

export async function authRegister(body: RegisterRequest) {
  const response = await authFetch<null>(`/api/auth/register`, {
    method: "POST",
    body,
  });

  return {
    message: response.message ?? undefined,
    code: response.code ?? undefined,
  };
}

export async function authVerifyEmail(body: VerifyEmailRequest) {
  const response = await authFetch<null>(`/api/auth/verify-email`, {
    method: "POST",
    body,
  });

  return {
    status: response.code ?? (response.success ? "SUCCESS" : undefined),
    message: response.message ?? undefined,
    code: response.code ?? undefined,
  };
}

export async function authResendOtp(body: ResendOtpRequest) {
  const response = await authFetch<null>(`/api/auth/resend-otp`, {
    method: "POST",
    body,
  });

  return {
    message: response.message ?? undefined,
    code: response.code ?? undefined,
  };
}

export async function authLogin(body: LoginRequest) {
  const response = await authFetch<{
    status: string;
    tempToken?: string;
    accessToken?: string;
    user?: AuthUser;
  }>(`/api/auth/login`, { method: "POST", body });

  return withResponseMeta(response);
}

export async function authLogin2fa(body: Login2faRequest) {
  const response = await authFetch<{
    status: string;
    accessToken?: string;
    user?: AuthUser;
  }>(`/api/auth/login/2fa`, { method: "POST", body });

  return withResponseMeta(response);
}

export async function authChangePasswordWithTempToken(
  body: ChangePasswordWithTempTokenRequest,
) {
  const response = await authFetch<null>(`/api/auth/change-password`, {
    method: "POST",
    body,
  });

  return {
    message: response.message ?? undefined,
    code: response.code ?? undefined,
  };
}

/**
 * POST /api/auth/refresh
 * Dùng chung lời gọi refresh một-lần của apiClient (F22): RoleGuard, HomeGateClient và request tự refresh
 * khi tải lại trang không còn gửi song song hai lần cùng một refresh token.
 */
export async function authRefresh(): Promise<{ accessToken: string }> {
  const accessToken = await refreshAccessToken();
  return { accessToken };
}

export async function authLogout() {
  const response = await authFetch<null>(`/api/auth/logout`, {
    method: "POST",
  });

  return {
    message: response.message ?? undefined,
    code: response.code ?? undefined,
  };
}

export async function authForgotPassword(body: ForgotPasswordRequest) {
  const response = await authFetch<null>(`/api/auth/forgot-password`, {
    method: "POST",
    body,
  });

  return {
    message: response.message ?? undefined,
    code: response.code ?? undefined,
  };
}

export async function authForgotPasswordVerifyOtp(
  body: VerifyForgotPasswordOtpRequest,
) {
  const response = await authFetch<{ resetToken?: string }>(
    `/api/auth/forgot-password/verify-otp`,
    { method: "POST", body },
  );

  return withResponseMeta(response);
}

export async function authForgotPasswordReset(
  body: ResetPasswordRequest,
) {
  const response = await authFetch<null>(`/api/auth/forgot-password/reset`, {
    method: "POST",
    body,
  });

  return {
    message: response.message ?? undefined,
    status: response.code ?? (response.success ? "SUCCESS" : undefined),
    code: response.code ?? undefined,
  };
}

export async function authGoogleUrl() {
  const response = await authFetch<{ url: string }>(`/api/auth/google/url`, {
    method: "GET",
  });

  return withResponseMeta(response);
}



export async function authGoogleCallback(body: GoogleCallbackRequest) {
  const response = await authFetch<{
    status: string;
    accessToken?: string;
    user?: AuthUser;
  }>(`/api/auth/google/callback`, { method: "POST", body });

  return withResponseMeta(response);
}
export async function authEnable2FA() {
  const response = await authProtectedFetch<null>(`/api/auth/2fa/enable`, {
    method: "POST",
  });

  return {
    message: response.message ?? undefined,
    code: response.code ?? undefined,
  };
}

export async function authEnable2FAVerify(body: Verify2FASettingRequest) {
  const response = await authProtectedFetch<null>(`/api/auth/2fa/enable/verify`, {
    method: "POST",
    body,
  });

  return {
    message: response.message ?? undefined,
    code: response.code ?? undefined,
  };
}

export async function authDisable2FA() {
  const response = await authProtectedFetch<null>(`/api/auth/2fa/disable`, {
    method: "POST",
  });

  return {
    message: response.message ?? undefined,
    code: response.code ?? undefined,
  };
}

export async function authDisable2FAVerify(body: Verify2FASettingRequest) {
  const response = await authProtectedFetch<null>(`/api/auth/2fa/disable/verify`, {
    method: "POST",
    body,
  });

  return {
    message: response.message ?? undefined,
    code: response.code ?? undefined,
  };
}