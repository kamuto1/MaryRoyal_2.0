# System Architecture

## Runtime

The application runs on Node.js with Express 4. Nunjucks renders HTML on the server with autoescaping enabled. Static CSS, JavaScript, and images are under `src/public`. Route modules are mounted from `src/routes` by `src/server.js`.

PostgreSQL is accessed through `pg`. `src/db/connection.js` wraps application queries in a transaction, switches to the restricted `mrs_app` role, and sets transaction-local `app.user_id` and `app.role` values from `AsyncLocalStorage`. The migrations under `supabase/migrations` install schema, grants, RLS policies, indexes, and module additions.

Authentication uses `express-session` with `connect-pg-simple`; passwords use PostgreSQL `crypt()` with bcrypt salts. Privileged roles use TOTP, with secrets encrypted using AES-256-GCM in the database. Session cookies are HttpOnly and SameSite=Lax, with Secure enabled in production.

## Main modules

`auth`, `dashboard`, `learners`, `staff`, `classes`, `attendance`, `curriculum`, `schemes`, `lesson-plans`, `timetable`, `exams`, `finance`, `payroll`, `leave`, `welfare`, `diary`, `complaints`, `feedback`, `pilot`, and `audit` are separate Express routers. Shared authorization and record helpers live in `src/middleware/auth.js`.

## Request flow

1. Helmet, compression, body parsing, and static application assets.
2. PostgreSQL-backed session load.
3. Same-origin validation for state-changing requests.
4. Private upload authentication and forced-password-change gate.
5. RLS request identity context and shared template locals.
6. Route-level authentication, role checks, validation, SQL, and rendering.

## AI boundary

The Curriculum Assistant uses application code, approved database records, full-text search, source excerpts, and deterministic templates. It makes no model or external AI calls. It does not answer from general knowledge when approved curriculum records are missing.

## Deployment boundary

Docker and staging configuration exist, but production deployment is not performed by this repository pass. Configure secrets and HTTPS at the deployment layer; never publish `.env.local` or a service-role key.
