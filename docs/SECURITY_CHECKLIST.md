# Security Implementation Register

Review date: 2026-11-23. Results distinguish source-level evidence from controls that require an isolated live deployment.

| # | Control | Implementation location | Test performed / result | State |
|---:|---|---|---|---|
| 01 | SQL injection | `src/db/connection.js`, route SQL | Source scan and route review: user values use parameters; dynamic ordering uses fixed branches. Full route audit remains. | Partial |
| 02 | XSS | Nunjucks configuration in `src/server.js` | Confirmed `autoescape: true`; client output sinks need continued review. | Partial |
| 03 | CSRF | `src/middleware/csrf.js` | Unit tests pass for same-origin, cross-origin, scheme downgrade, missing source, and safe reads. | Implemented; proxy configuration still needs staging verification |
| 04 | Secure file uploads | `src/routes/learners.js`, `src/routes/curriculum.js`, `/uploads` gate in `src/server.js` | Existing upload validation found; upload route and file-object access were not exhaustively penetration-tested. | Partial |
| 05 | SSRF | `src/lib/local-ai-config.js` | Unit tests reject remote/credentialed AI endpoints; no general-purpose URL fetch or webhook receiver identified in scoped scan. | Implemented for AI; other routes require audit |
| 06 | BOLA/IDOR | Route-level role/ownership checks and RLS migrations | A full disposable local DB run passed 457 tests; a later rerun had one load-related timeout that passed on isolated retry. Browser smoke completed privileged 2FA. | Verified by repository tests; production role matrix still needs deployment review |
| 07 | Rate limiting | `src/routes/auth.js` and module routes | Login/account lockout and existing notification limits found; no independent proxy-level test performed. | Partial |
| 08 | Password hashing | PostgreSQL `crypt()` across auth/account setup | Source confirms bcrypt salt use; no plaintext hashes introduced. | Implemented |
| 09 | MFA protection | `src/middleware/auth.js`, `src/routes/auth.js`, `src/lib/totp-secrets.js` | Unit and integration tests exercise real TOTP setup and verification; browser smoke authenticated a head teacher. | Verified in disposable test environment |
| 10 | Server-side permissions | `src/middleware/auth.js`, route middleware, PostgreSQL RLS | Disposable local DB role and route tests passed; latest full rerun had one non-reproducing timeout and 2 dataset-dependent skips. | Verified in disposable test environment |
| 11 | RLS | `supabase/migrations/001–047` | Migrations applied to an isolated local database; RLS integration tests passed. | Verified in disposable test environment |
| 12 | JWT secret protection | No JWT authentication found | JWT control is not applicable to the session-based application. | N/A |
| 13 | API key protection | No curriculum AI provider | The Curriculum Assistant performs local database queries and deterministic templates; it has no AI service key or external provider. | N/A |
| 14 | No auth tokens in web storage | `src/public` | No `localStorage` or `sessionStorage` authentication token use found in scoped scan; session cookie is HttpOnly. | Implemented for current auth |
| 15 | Remove default credentials | `src/routes/learners.js`, `src/db/seed.js` | Learner creation uses a random password shown once in the admission response and requires change at first login. Demo seed requires explicit opt-in and refuses production. | Implemented for app and seed |
| 16 | CORS policy | Express app | No CORS middleware or cross-origin API enabled. Browser writes use Origin/Referer validation. | N/A for current same-origin UI; proxy check pending |
| 17 | Webhook signatures | Route scan | No webhook endpoint currently exists. | N/A |
| 18 | Source maps | `src/public` and deployment assets | No public `.map` files found under `src/public`; external deployment assets not checked. | Partial |
| 19 | Clean production logs | Auth/route logging | Assistant questions and curriculum source text are not sent to an external service. Shared error handler still needs structured redaction review. | Partial |
| 20 | Dependency security | `package.json`, lockfile | `npm audit --omit=dev`: zero production findings after removing `xlsx`; `uuid` pinned to patched 11.1.1 for ExcelJS. Full audit retains six findings in development-only Vitest/Vite tooling. | Production dependencies clear; dev tool upgrade remains |

This register does not claim completion for items whose verification requires a populated test environment, dependency replacement, or deployment access.
