# Deployment Guide

The maintained staging and production checklist is [DEPLOYMENT.md](DEPLOYMENT.md). It covers the current Docker/Express/PostgreSQL stack, environment setup, migrations, HTTPS, and deployment blockers.

Production requires a unique `SESSION_SECRET` of at least 32 characters and a `TOTP_ENCRYPTION_KEY` generated with `openssl rand -hex 32`. If a trusted reverse proxy terminates TLS, set `TRUST_PROXY=1` only for the single known proxy hop. Leave `ALLOW_DEMO_SEED=false`; the fixture seed refuses production. The deterministic Curriculum Assistant needs no model, API key, or separate service.

Do not deploy this checkout until the full security checklist, authenticated workflows, database migration plan, and a staging restore rehearsal have passed. Production deployment was not performed in this pass.
