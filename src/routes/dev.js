const express = require('express');
const router = express.Router();
const { metric } = require('@vercel/functions');
const { queryAll, queryOne } = require('../db/connection');
const { requireAuth, requireRole, logAudit } = require('../middleware/auth');
const backupService = require('../lib/backup-service');
const supportRoutes = require('./dev-support');

// Staff counts are derived by role; no personal data is selected here.
const TEACHER_ROLES = ['teacher', 'senior_teacher'];
const STAFF_ROLES = ['director', 'head_teacher', 'deputy', 'secretary', 'accountant', 'non_teaching_staff'];

/**
 * GET /dev — counts and labels only. Direct support requests are the only
 * user-message content visible to the Developer; other private records remain restricted.
 */
router.get('/', requireAuth, requireRole('developer'), async (req, res, next) => {
  try {
    const totals = await queryOne(`
      SELECT
        (SELECT COUNT(*)::int FROM profiles) AS accounts,
        (SELECT COUNT(*)::int FROM learners) AS learners,
        (SELECT COUNT(*)::int FROM guardians) AS guardians,
        (SELECT COUNT(*)::int FROM session WHERE expire > NOW()) AS active_sessions,
        (SELECT COUNT(*)::int FROM audit_log
          WHERE action = 'FAILED_LOGIN' AND created_at > NOW() - INTERVAL '24 hours') AS failed_logins_24h,
        (SELECT COUNT(*)::int FROM profiles WHERE locked_until > NOW()) AS lockouts,
        (SELECT COUNT(*)::int FROM _migrations) AS migrations_applied,
        (SELECT MAX(created_at) FROM audit_log WHERE action ILIKE '%BACKUP%') AS last_backup,
        (SELECT COUNT(*)::int FROM developer_support_conversations WHERE status <> 'resolved') AS support_active,
        (SELECT COUNT(*)::int FROM developer_support_conversations
          WHERE status <> 'resolved' AND priority = 'urgent') AS support_urgent,
        (SELECT COUNT(*)::int FROM developer_support_tickets) AS support_tickets
    `);

    // Backup status is metadata only: file names, kinds, times and sizes.
    // Backup contents (which may contain personal data) are never loaded here.
    let backupState = {
      last_backup: null, last_manual: null, last_daily: null, last_weekly: null
    };
    let backups = [];
    let backupError = null;
    try {
      [backupState, backups] = await Promise.all([
        backupService.readBackupState(),
        backupService.listBackups(5)
      ]);
    } catch (backupErr) {
      console.error('Developer panel could not load database backup metadata:', backupErr.message);
      backupError = 'Private backup storage is unavailable. Backup and restore actions may fail until storage is repaired.';
    }
    const formatBackupTime = value => value
      ? new Date(value).toISOString().slice(0, 16).replace('T', ' ')
      : 'Never';

    const roleRows = await queryAll(
      'SELECT role, COUNT(*)::int AS count FROM profiles GROUP BY role ORDER BY role'
    );
    const roles = roleRows.map(row => ({ label: row.role.replace(/_/g, ' '), count: row.count }));
    const countFor = names => roleRows
      .filter(row => names.includes(row.role))
      .reduce((sum, row) => sum + row.count, 0);

    const metrics = [
      { label: 'Total accounts', value: totals.accounts, icon: 'users' },
      { label: 'Teachers', value: countFor(TEACHER_ROLES), icon: 'staff' },
      { label: 'Other staff', value: countFor(STAFF_ROLES), icon: 'briefcase' },
      { label: 'Learners', value: totals.learners, icon: 'learners' },
      { label: 'Guardians', value: totals.guardians, icon: 'parent' },
      { label: 'Active sessions', value: totals.active_sessions, icon: 'apps' },
      { label: 'Failed logins (24 h)', value: totals.failed_logins_24h, icon: 'warning' },
      { label: 'Accounts locked', value: totals.lockouts, icon: 'lock' },
      { label: 'Migrations applied', value: totals.migrations_applied, icon: 'table' },
      {
        label: 'Last backup',
        value: formatBackupTime(totals.last_backup || backupState.last_backup),
        icon: 'clock'
      },
      {
        label: 'Last daily backup',
        value: formatBackupTime(backupState.last_daily),
        icon: 'calendar-check'
      },
      {
        label: 'Last weekly backup',
        value: formatBackupTime(backupState.last_weekly),
        icon: 'calendar-check'
      }
    ];

    res.render('dev/index.njk', {
      title: 'Developer Control Panel',
      metrics,
      roles,
      backups,
      backupError,
      supportOverview: {
        active: totals.support_active,
        urgent: totals.support_urgent,
        tickets: totals.support_tickets
      },
      backupStatus: {
        daily: formatBackupTime(backupState.last_daily),
        weekly: formatBackupTime(backupState.last_weekly)
      },
      backupDirLabel: 'private Supabase Storage',
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });

  } catch (err) {
    next(err);
  }
});

router.use('/support', supportRoutes);

/**
 * POST /dev/backup — create a timestamped database backup in private storage.
 * Only file metadata is returned to the browser; the dump is never served.
 */
router.post('/backup', requireAuth, requireRole('developer'), async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  try {
    const result = await backupService.createBackup({ kind: 'manual' });
    try {
      await logAudit(req.session.user.id, 'BACKUP_CREATED_MANUAL', 'system', null, null, {
        filename: result.filename,
        kind: result.kind,
        created_at: result.createdAt,
        table_count: result.tableCount,
        size_bytes: result.sizeBytes
      });
    } catch (auditErr) {
      // A failed audit entry must not hide a completed backup from the user.
      console.error('Backup audit write failed:', auditErr.message);
    }
    outcome = 'success';
    return res.redirect('/dev?success=' + encodeURIComponent(
      `Backup created in private storage: ${result.filename}`
    ));
  } catch (err) {
    console.error('Manual database backup failed:', err.message);
    return res.redirect('/dev?error=' + encodeURIComponent(
      'Backup could not be completed. Check private storage configuration and try again.'
    ));
  } finally {
    metric('database.backups.created', 1, { kind: 'manual', outcome });
    metric('database.backups.duration_ms', performance.now() - startedAt, { kind: 'manual', outcome });
  }
});

router.post('/backup/:filename/restore', requireAuth, requireRole('developer'), async (req, res) => {
  const startedAt = performance.now();
  let outcome = 'error';
  let safetyBackup = null;
  try {
    if (String(req.body.confirmation || '').trim() !== 'RESTORE') {
      outcome = 'validation_error';
      return res.redirect('/dev?error=' + encodeURIComponent(
        'Type RESTORE exactly to confirm a database restore.'
      ));
    }

    safetyBackup = await backupService.createBackup({ kind: 'manual' });
    const restored = await backupService.restoreBackup(req.params.filename);
    let auditWarning = '';
    try {
      await logAudit(req.session.user.id, 'DATABASE_RESTORED', 'system', null, null, {
        filename: restored.filename,
        created_at: restored.createdAt,
        table_count: restored.tableCount,
        row_count: restored.rowCount,
        safety_backup: safetyBackup.filename
      });
    } catch (auditErr) {
      console.error('Database restore audit write failed:', auditErr.message);
      auditWarning = ' The restore completed, but its audit entry could not be recorded.';
    }
    outcome = 'success';
    return res.redirect('/dev?success=' + encodeURIComponent(
      `Database restored from ${restored.filename}. A pre-restore safety backup was saved as ${safetyBackup.filename}.${auditWarning}`
    ));
  } catch (err) {
    console.error('Database restore failed:', err.message);
    const safetyNotice = safetyBackup
      ? ` The pre-restore safety backup ${safetyBackup.filename} was retained.`
      : '';
    return res.redirect('/dev?error=' + encodeURIComponent(
      `Restore failed. The live database was not changed.${safetyNotice}`
    ));
  } finally {
    metric('database.restores.completed', 1, { outcome });
    metric('database.restores.duration_ms', performance.now() - startedAt, { outcome });
  }
});

/**
 * The raw query runner and record editor were removed by owner decision.
 * Old bookmarks get a clear explanation and a redirect, not a dead-end 404.
 */
async function toolRemoved(req, res, next) {
  try {
    await logAudit(req.session.user.id, 'DEV_TOOL_REMOVED', 'system', null, null, {
      path: req.path,
      decision: 'Schema changes and record edits must go through audited application flows or migrations.'
    });
  } catch (err) {
    return next(err);
  }
  res.redirect('/dev?error=' + encodeURIComponent(
    'The query runner and record editor have been removed. Schema changes are made through migrations.'
  ));
}

router.all('/query', requireAuth, requireRole('developer'), toolRemoved);
router.all('/edit', requireAuth, requireRole('developer'), toolRemoved);

module.exports = router;
