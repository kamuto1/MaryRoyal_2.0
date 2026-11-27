-- The application role needs read access to the migration ledger and the
-- session store for the Developer dashboard's aggregate counts.
GRANT SELECT ON _migrations TO mrs_app;
GRANT SELECT ON "session" TO mrs_app;
