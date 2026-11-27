# Production deployment

The Express application runs as a Vercel Function. Supabase provides PostgreSQL
and private object storage for learner attachments, curriculum uploads, scheme
PDFs, and developer backups. Vercel serves the static files from `public/`.

## Supabase

- The production database has the repository's 71 migrations applied. The
  application and one-time Developer bootstrap use the Supabase session
  pooler. Vercel's app connection uses the bundled Supabase CA and verifies
  the certificate and hostname.
- Do not run the demo seed script against production.
- The application uses the private `mrs-school-private` Storage bucket. It
  stores uploaded files and database backups there; private files are served
  only through authenticated application routes.
- The six pre-existing Supabase Storage objects are not modified by this app.

## Vercel environment variables

Set these for Production and Preview in the `mary-royal-2` Vercel team:

- `DATABASE_URL`: session-pooler URI using the dashboard's
  `postgres.<project-ref>` username and `aws-0-eu-west-1.pooler.supabase.com`
  host. Do not add an `sslmode` query; the app loads the bundled CA and applies
  strict TLS verification.
- `SUPABASE_URL`: the Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: server-only secret used for private file storage.
- `SUPABASE_STORAGE_BUCKET`: `mrs-school-private`.
- `SESSION_SECRET`: random secret with at least 32 characters.
- `TOTP_ENCRYPTION_KEY`: 64 hexadecimal characters (32 random bytes).
- `CRON_SECRET`: random secret with at least 32 characters for Vercel Cron.
- `NODE_ENV`: `production`.

Never expose the service role key or database URL to browser code or prefix
them with `NEXT_PUBLIC_` / `VITE_`.

Vercel deploys the Express app from `src/server.js`, includes server-rendered
templates, serves root `public/`, and schedules academic-calendar processing
and private database backups. The application does not write persistent data to
the function filesystem.

## First administrator

After the Vercel environment is configured, run
`npm run db:bootstrap-developer` once from a trusted workstation with
`NODE_ENV=production`, the production `DATABASE_URL`, a chosen
`BOOTSTRAP_DEV_USERNAME`, and a `BOOTSTRAP_DEV_PASSWORD` of at least 16
characters. The command refuses to run if a Developer account already exists
and forces the new Developer to change the temporary password on first sign-in.
The Developer creates the Director; only the Director creates other accounts.

Do not put production credentials in Git. `.env.local`, local `uploads/`, and
generated backups are ignored by Git. Source curriculum PDFs remain in the
repository; application uploads live in the private Supabase Storage bucket.
