import { Router } from 'express';

import { createRateLimiter } from '../../core/middleware/rate-limit.js';
import { validate } from '../../core/middleware/validate.js';
import { exposeCsrfToken, verifyCsrfToken } from '../../core/security/csrf.js';
import { PostgresRateLimitStore } from '../../core/security/postgres-rate-limit-store.js';
import { asyncHandler } from '../../core/utils/async-handler.js';
import {
  login,
  showForgotPassword,
  validatePasswordForm,
  requestPasswordReset,
  showResetPassword,
  resetPassword,
  showChangePassword,
  changePassword,
  logout,
  register,
  resendVerification,
  showLogin,
  showMfaChallenge,
  showRegister,
  showVerificationPending,
  verifyEmail,
  verifyMfaChallenge,
  verifyRecoveryChallenge,
} from './auth.controller.js';
import { requireAuthentication, requireGuest } from './auth.middleware.js';
import {
  loginSchema,
  resetPasswordSchema,
  changePasswordSchema,
  mfaTokenSchema,
  normalizeEmail,
  recoveryCodeSchema,
  registerSchema,
  resendVerificationSchema,
} from './auth.schemas.js';
import { validateAuthForm } from './auth.validation.js';

const loginIpLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  store: new PostgresRateLimitStore({ scope: 'auth.login.ip' }),
});

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  keyGenerator: (request) => `${request.ip}:${normalizeEmail(request.body?.email)}`,
  store: new PostgresRateLimitStore({ scope: 'auth.login.account' }),
});

const registrationLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 3,
  store: new PostgresRateLimitStore({ scope: 'auth.register.ip' }),
});

const verificationResendIpLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  store: new PostgresRateLimitStore({ scope: 'auth.verify-email.resend.ip' }),
});

const verificationResendEmailLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 3,
  keyGenerator: (request) => normalizeEmail(request.body?.email),
  store: new PostgresRateLimitStore({ scope: 'auth.verify-email.resend.account' }),
});

const mfaLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  limit: 8,
  keyGenerator: (request) => `${request.ip}:${request.session?.pendingMfaUserId ?? 'none'}`,
  store: new PostgresRateLimitStore({ scope: 'auth.mfa.challenge' }),
});

export const authRouter = Router();

authRouter.get('/register', requireGuest, exposeCsrfToken, showRegister);
authRouter.post(
  '/register',
  requireGuest,
  exposeCsrfToken,
  verifyCsrfToken,
  registrationLimiter,
  validateAuthForm({
    schema: registerSchema,
    view: 'auth/register',
    pageTitle: 'Crear cuenta',
  }),
  asyncHandler(register),
);

authRouter.get(
  '/verify-email/pending',
  requireGuest,
  exposeCsrfToken,
  asyncHandler(showVerificationPending),
);
authRouter.post(
  '/verify-email/resend',
  requireGuest,
  exposeCsrfToken,
  verifyCsrfToken,
  verificationResendIpLimiter,
  verificationResendEmailLimiter,
  validateAuthForm({
    schema: resendVerificationSchema,
    view: 'auth/verify-email-pending',
    pageTitle: 'Verifica tu correo',
  }),
  asyncHandler(resendVerification),
);
authRouter.get('/verify-email', requireGuest, asyncHandler(verifyEmail));

authRouter.get('/login', requireGuest, exposeCsrfToken, showLogin);
authRouter.post(
  '/login',
  requireGuest,
  exposeCsrfToken,
  verifyCsrfToken,
  loginIpLimiter,
  loginLimiter,
  validateAuthForm({
    schema: loginSchema,
    view: 'auth/login',
    pageTitle: 'Iniciar sesión',
  }),
  asyncHandler(login),
);

authRouter.get('/mfa', requireGuest, exposeCsrfToken, showMfaChallenge);
authRouter.post(
  '/mfa',
  requireGuest,
  exposeCsrfToken,
  verifyCsrfToken,
  mfaLimiter,
  validate({ body: mfaTokenSchema }),
  asyncHandler(verifyMfaChallenge),
);
authRouter.post(
  '/mfa/recovery',
  requireGuest,
  exposeCsrfToken,
  verifyCsrfToken,
  mfaLimiter,
  validate({ body: recoveryCodeSchema }),
  asyncHandler(verifyRecoveryChallenge),
);

authRouter.post(
  '/logout',
  requireAuthentication,
  exposeCsrfToken,
  verifyCsrfToken,
  asyncHandler(logout),
);

const passwordResetIpLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  store: new PostgresRateLimitStore({ scope: 'auth.password-reset.ip' }),
});
const passwordResetEmailLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 3,
  keyGenerator: (request) => normalizeEmail(request.body?.email),
  store: new PostgresRateLimitStore({ scope: 'auth.password-reset.email' }),
});
const passwordChangeLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  keyGenerator: (request) => String(request.context.user.id),
  store: new PostgresRateLimitStore({ scope: 'auth.password-change' }),
});
const passwordSubmitLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  store: new PostgresRateLimitStore({ scope: 'auth.password-reset.submit' }),
});
authRouter.get('/forgot-password', requireGuest, exposeCsrfToken, showForgotPassword);
authRouter.post(
  '/forgot-password',
  requireGuest,
  exposeCsrfToken,
  verifyCsrfToken,
  passwordResetIpLimiter,
  passwordResetEmailLimiter,
  validatePasswordForm(resendVerificationSchema, 'request'),
  asyncHandler(requestPasswordReset),
);
authRouter.get('/reset-password', requireGuest, exposeCsrfToken, showResetPassword);
authRouter.post(
  '/reset-password',
  requireGuest,
  exposeCsrfToken,
  verifyCsrfToken,
  passwordSubmitLimiter,
  validatePasswordForm(resetPasswordSchema, 'reset'),
  asyncHandler(resetPassword),
);
authRouter.get('/change-password', requireAuthentication, exposeCsrfToken, showChangePassword);
authRouter.post(
  '/change-password',
  requireAuthentication,
  exposeCsrfToken,
  verifyCsrfToken,
  passwordChangeLimiter,
  validatePasswordForm(changePasswordSchema, 'change'),
  asyncHandler(changePassword),
);
