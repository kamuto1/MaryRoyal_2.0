import { describe, it, expect, vi } from 'vitest';
const { requireAuth, requireRole } = require('../../src/middleware/auth');

function response() {
  return { redirect: vi.fn((url) => url) };
}

describe('shared authentication gate', () => {
  it('lets the Director use operational routes without granting developer-only routes', () => {
    const req = { session: { user: { role: 'director' } } };
    const next = vi.fn();
    const res = {
      ...response(),
      status: vi.fn(() => res),
      render: vi.fn()
    };

    requireRole('teacher')(req, res, next);
    expect(next).toHaveBeenCalledOnce();

    const developerOnlyNext = vi.fn();
    requireRole('developer')(req, res, developerOnlyNext);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(developerOnlyNext).not.toHaveBeenCalled();
  });

  it('requires TOTP for privileged routes, not only the dashboard', () => {
    const req = {
      session: { user: { role: 'accountant', totp_enabled: true, totp_verified: false } },
      path: '/finance/payments', originalUrl: '/finance/payments'
    };
    const res = response();
    const next = vi.fn();
    requireAuth(req, res, next);
    expect(res.redirect).toHaveBeenCalledWith('/verify-2fa');
    expect(next).not.toHaveBeenCalled();
  });

  it('keeps unconfigured privileged accounts in TOTP setup', () => {
    const req = {
      session: { user: { role: 'director', totp_enabled: false, totp_verified: false } },
      path: '/finance', originalUrl: '/finance'
    };
    const res = response();
    requireAuth(req, res, vi.fn());
    expect(res.redirect).toHaveBeenCalledWith('/setup-2fa');
  });

  it('allows only the verification flow before TOTP is completed', () => {
    const req = {
      session: { user: { role: 'head_teacher', totp_enabled: true, totp_verified: false } },
      path: '/verify-2fa', originalUrl: '/verify-2fa'
    };
    const next = vi.fn();
    requireAuth(req, response(), next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('requires a forced password change before entering TOTP setup', () => {
    const req = {
      session: { user: { role: 'director', totp_enabled: false, totp_verified: false, must_change_password: true } },
      path: '/setup-2fa', originalUrl: '/setup-2fa'
    };
    const res = response();
    requireAuth(req, res, vi.fn());
    expect(res.redirect).toHaveBeenCalledWith('/accounts/change-password');
  });

  it('allows the mounted password-change route before TOTP verification', () => {
    const req = {
      session: { user: { role: 'director', totp_enabled: true, totp_verified: false, must_change_password: true } },
      baseUrl: '/accounts', path: '/change-password', originalUrl: '/accounts/change-password'
    };
    const next = vi.fn();
    requireAuth(req, response(), next);
    expect(next).toHaveBeenCalledOnce();
  });
});
