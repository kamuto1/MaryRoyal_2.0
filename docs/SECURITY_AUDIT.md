# Security Audit

## Verified changes in this pass

- Privileged routes require TOTP verification centrally; the former GET skip links/routes were removed. TOTP secrets are encrypted at rest, and legacy plaintext values are migrated after a successful verification.
- Login rotates the session identifier, constrains redirects to local paths, and passwords remain bcrypt hashes via PostgreSQL `crypt()`.
- Production startup rejects missing or short session secrets. Development receives a random process secret rather than a known constant.
- Mutating browser requests require a same-host Origin or Referer. SameSite cookies remain enabled.
- Logout is POST, and private uploads require an authenticated session that has completed forced password change.
- Newly admitted learner accounts receive a random temporary password and a mandatory password change. The credential is displayed once only to authorised admission staff.
- One-time learner credentials are rendered in the admission response and are not put in the PostgreSQL session store.
- AI requests are opt-in and loopback-only; response bodies and provider errors are not logged.

## Limits

Origin checking is a browser CSRF control and does not replace authorization. The repository contains no production source maps in `src/public`; this does not establish deployment CDN behavior. No webhook receiver was found in the reviewed application routes. `npm audit --omit=dev` reports zero production dependency vulnerabilities; the full audit still reports six advisories in development-only Vitest/Vite tooling. The suggested remedy is a breaking Vitest major upgrade, so it remains outstanding.

Role, RLS, MFA and integration checks passed on a disposable local database. One late full-suite rerun hit a 20-second timeout under load; the affected test passed on an isolated retry. The full curriculum coverage audit was skipped because the demo seed does not import the school's KICD curriculum dataset.

No production secrets, accounts, or records were accessed or changed. See `SECURITY_CHECKLIST.md` for the 20 controls and evidence state.
