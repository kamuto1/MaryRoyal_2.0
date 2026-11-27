# Production deployment

The school system is an Express server-rendered app. Render runs the app and its
PDF/file workflows; Supabase provides PostgreSQL; Vercel forwards the public
site to Render. Uploaded learner documents and curriculum PDFs must live on the
Render disk because the app stores private files on its filesystem.

## Supabase

1. Link the repository's Supabase CLI project to `cszawuyayxgsakzkxxuq`.
2. The Render Blueprint runs the repository's migration runner before each
   deployment. It records applied files in `_migrations`; do not also run
   `supabase db push` against this database, because that uses a separate
   migration history and would try to apply the same SQL again.
3. Do not run the demo seed script against production.
4. Use the Supabase session pooler connection string for `DATABASE_URL` on
   Render. Its IPv4 endpoint is reachable from Render; the direct endpoint is
   IPv6-only for this project. Keep the password in the provider's secret
   environment field. The repository image includes Supabase's public root CA
   at `/app/certs/supabase-prod-ca-2021.crt`.

## Render

Create a Blueprint from `render.yaml`. It configures a Docker web service in
Frankfurt, a pre-deploy database migration, a `/healthz` health check, and a
1 GB disk mounted at `/app/uploads`. The Starter service and persistent disk are
paid Render resources; review the current price in Render before provisioning.

Set these values in the Render service's secret environment fields:

- `DATABASE_URL`: Supabase session-pooler PostgreSQL URI, with the dashboard's
  `postgres.<project-ref>` username and `?sslmode=verify-full&sslrootcert=/app/certs/supabase-prod-ca-2021.crt` appended. This verifies both the server certificate and hostname.
- `SESSION_SECRET`: a random value with at least 32 characters.
- `TOTP_ENCRYPTION_KEY`: exactly 64 hexadecimal characters (32 random bytes).
- `APP_ORIGINS`: the exact public Vercel origin, such as
  `https://maryroyal-school-system.vercel.app`.

`TRUST_PROXY=1` is already set by the Blueprint. The health check verifies that
the database is reachable. Render runs migrations before each deployment.

## Vercel

Import the GitHub repository into the `mary-royal-2` Vercel team. The root
`vercel.json` forwards all paths to
`https://maryroyal-school-system.onrender.com`; keep the Render service name in
sync with that hostname. Vercel external rewrites are not cached by default,
which preserves the app's private session responses.

After Vercel assigns the project's domain, put that exact HTTPS origin in
Render's `APP_ORIGINS`. Add any custom production domain there as well.

## First administrator

After migrations finish, run the one-time command from the Render service shell
with `NODE_ENV=production`, `DATABASE_URL`, `BOOTSTRAP_DEV_USERNAME`, and a
`BOOTSTRAP_DEV_PASSWORD` of at least 16 characters in that shell's environment:

```sh
npm run db:bootstrap-developer
```

The command refuses to run if a developer account already exists. The new
developer must change the temporary password at first sign-in. The developer
can then create the director; only the director can create staff, learner, and
parent accounts.

## Local files

Do not commit `.env.local`, database credentials, backups, or files from
`uploads/`. Existing PDFs in `Documents/` are source materials; files uploaded
through the live app belong on the persistent Render disk.
