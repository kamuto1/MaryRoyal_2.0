# Mary Royal School System — Staging & Production Deployment Guide

## Institutional Deployment Overview
- **System**: New Mary Royal School System (MRS)
- **Target Organization**: Mary Royal School, Obunga, Kisumu, Kenya
- **Platform**: SSR Node.js (Express + Nunjucks) with PostgreSQL 16
- **Current Deployment Status**: **PREPARED / BLOCKED (Awaiting Credentials)**

> [!WARNING]
> **BLOCKER NOTED**: A staging target server (host/IP) and remote SSH/cloud credentials have **not** been provided. In strict adherence to Stage F constraints, no remote deployment has been executed, and no external DNS domain points to the application. All deployment configurations and checklists are prepared below for instantaneous activation once credentials are furnished.

---

## 1. Staging Deployment Checklist

### Preflight Verification
- [ ] Staging Linux host provisioned (Ubuntu 22.04 LTS / Debian 12 recommended) with Docker and Docker Compose installed.
- [ ] Database credentials, session secrets, and port allocations generated (`.env.staging`).
- [ ] Domain / internal subdomain DNS `A` record mapped to staging host IP.
- [ ] Let's Encrypt / TLS certificate issued for secure HTTPS transmission.
- [ ] Firewall configured: Ports 80 and 443 open for web traffic; PostgreSQL port 5432 bound strictly to `localhost` / private Docker network.

### Automated Container Deployment
Execute the following commands on the staging host:
```bash
# 1. Clone authorized repository branch
git clone <staging_repo_url> /opt/mrs-staging
cd /opt/mrs-staging

# 2. Configure environment
cp .env.example .env.staging
# Populate DATABASE_URL and a random SESSION_SECRET (at least 32 characters).
# Set TRUST_PROXY=1 only when one trusted proxy terminates HTTPS before Node.

# 3. Bring up PostgreSQL database and application containers
docker compose -f docker-compose.staging.yml --env-file .env.staging up -d --build

# 4. Run automated database migrations (001 through 047)
docker compose -f docker-compose.staging.yml exec app node src/db/migrate.js

# 5. Do not load demo fixtures into staging or production.
# For disposable local testing only, set ALLOW_DEMO_SEED=true and run npm run db:seed.

# 6. Verify container health status
docker compose -f docker-compose.staging.yml ps
```

### Staging Verification Smoke Tests
- [ ] `GET /` redirects to `/login` with HTTP 302/200.
- [ ] Log in as all 11 roles (`dev`, `director`, `headteacher`, `deputy`, `seniorteacher`, `staff`, `secretary`, `accountant`, `teacher`, `learner`, `parent`).
- [ ] Verify attendance marking for Grade 4.
- [ ] Verify marks entry grid and results summary.
- [ ] Verify welfare savings scheme balances and loan application.
- [ ] Verify teacher-to-parent diary messaging.
- [ ] Verify printable receipts, payslips, report cards, and admission slips render properly without browser UI controls.

---

## 2. Kenya Data Protection Act 2019 — Production Compliance Gates

Under Section 31 and Part IV of the Kenya Data Protection Act (KDPA), 2019, Mary Royal School operates as both a Data Controller and Data Processor handling sensitive personal data of children. **Real learner data must NEVER be loaded into staging or production until every statutory gate below is formally signed off:**

1. **ODPC Registration**:
   - Register Mary Royal School as a Data Controller and Data Processor on the Office of the Data Protection Commissioner (ODPC) portal (`odpc.go.ke`).
   - Archive Certificate of Registration.
2. **Designation of Data Protection Officer (DPO)**:
   - Formally designate a school staff member (e.g. Deputy Head Teacher) as institutional DPO.
   - File DPO contact details with the ODPC.
3. **Parental / Legal Guardian Consent**:
   - Signed physical or electronic consent forms on file for every learner regarding performance records, medical contacts, and portal accounts.
4. **Staff Confidentiality & NDAs**:
   - All 10 teachers and administrative personnel sign data confidentiality agreements acknowledging penalties under Section 72 of KDPA for unauthorized disclosure.
5. **Physical & Network Security**:
   - Production server in Obunga administrative office secured in a locked server rack with UPS battery backup.
   - Disk-level encryption (LUKS / BitLocker) and enforced HTTPS/TLS encryption in transit.
6. **Data Retention & Destruction Policy**:
   - Formally adopt retention schedule defined in `docs/DATA_RETENTION.md`.
7. **Tested Disaster Recovery & Restore Runbook**:
   - Execute and verify a trial cold database restore using `docs/RESTORE.md`.
