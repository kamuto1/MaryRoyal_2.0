# UX Audit

## Current interface

The app uses a shared Nunjucks layout, blue/white school identity, responsive sidebar and mobile tabs, reusable CSS tokens, server-rendered forms and tables, and role-specific navigation templates. Existing pages cover the operational modules listed in `SYSTEM_ARCHITECTURE.md`.

## Changes in this pass

The login page now has a school-branded split layout, the school motto, clear portal sign-in copy, accessible labels, status/error messaging, password visibility control, and a small-screen stacked layout. Sign-out is an explicit POST action. The learner admission credential is announced as a one-time action and requires the learner to replace the generated password.

## Follow-up

The authenticated application-wide redesign is not complete in this pass. Existing Playwright tests previously recorded 375px and desktop checks, but they were not rerun against valid account fixtures after this change. Verify keyboard focus, contrast, reduced motion, screen-reader flow, and printed reports against a populated staging environment.
