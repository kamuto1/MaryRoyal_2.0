# Implementation Roadmap

Status date: 2026-11-23.

| Area | State | Evidence / next action |
|---|---|---|
| Repository and architecture audit | Completed for source/configuration review | See `FULL_SYSTEM_AUDIT.md` and `SYSTEM_ARCHITECTURE.md`. |
| Session and TOTP hardening | Implemented; focused tests added | Unit, integration and head-teacher browser 2FA smoke tests pass on isolated fixtures. |
| CSRF origin control | Implemented; focused tests added | Verify through the configured production reverse proxy. |
| Private upload gate | Implemented at session boundary | Complete object-level file authorization audit. |
| Learner initial credentials | Implemented as one-time random secret rendered once, without session storage, and forced change | Verify admission workflow on isolated PostgreSQL fixtures. |
| Login redesign | Implemented | Mobile and desktop browser checks pass; broader authenticated workflow review remains. |
| Deterministic Curriculum Assistant | Existing approved-record search and rule-based drafts; assistant search interface in progress | Complete end-to-end assistant workflow and permission tests; no model or external service is used. |
| Existing school modules | Present in repository | Full suite passes on an isolated local demo database; curriculum corpus checks require the separate KICD import. |
| Security checklist | Reviewed and recorded | Production-facing controls have focused and integration coverage; deployment-only items remain open. |
| Dependency audit | ExcelJS replaces vulnerable `xlsx`; patched `uuid` override applied | Production dependency audit is clear; upgrade development-only Vitest/Vite tooling after compatibility review. |
| Performance | Historical Lighthouse data exists | Collect current benchmarks on staging; query plans need representative data. |
| Deployment and recovery | Existing guides updated | External host and a verified backup/restore rehearsal are still required. |

Do not run the demo seed script or a database reset against production. Use a disposable local database for integration fixtures.
