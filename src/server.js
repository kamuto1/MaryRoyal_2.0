require('dotenv').config({ path: '.env.local' });

const express = require('express');
const nunjucks = require('nunjucks');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { metric } = require('@vercel/functions');
const {
  pool, runWithSecurityContext, isRequestAuditRecorded
} = require('./db/connection');
const { getUserShellState } = require('./lib/notifications');
const { verifyRequestOrigin } = require('./middleware/csrf');
const { logAudit } = require('./middleware/auth');
const { getCurrentSchoolYear } = require('./lib/school-year');
const { gradeLabel } = require('./lib/grade-label');
const { startAcademicCalendarScheduler } = require('./lib/academic-calendar');
const { runAcademicCalendarAutomation } = require('./lib/academic-calendar');
const fileStorage = require('./lib/file-storage');
const { getSchoolIdentity } = require('./lib/school-identity');
const AUDITED_WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function getAuditRoute(req) {
  const matchedPath = Array.isArray(req.route?.path)
    ? req.route.path.find(routePath => typeof routePath === 'string')
    : req.route?.path;
  const routeSegments = String(matchedPath || req.path).split('/').filter(Boolean);
  const requestSegments = String(req.originalUrl || req.path).split('?')[0].split('/').filter(Boolean);
  const prefixSegments = requestSegments.slice(0, Math.max(0, requestSegments.length - routeSegments.length));
  return `/${[...prefixSegments, ...routeSegments].join('/')}`;
}

function isAuthorizedCronRequest(req) {
  const expected = process.env.CRON_SECRET || '';
  const supplied = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  return expected.length >= 32 && supplied.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

if (process.env.NODE_ENV === 'production' && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32)) {
  throw new Error('SESSION_SECRET must be configured with at least 32 characters in production.');
}
if (process.env.NODE_ENV === 'production' && !/^[a-f\d]{64}$/i.test(process.env.TOTP_ENCRYPTION_KEY || '')) {
  throw new Error('TOTP_ENCRYPTION_KEY must be a 64-character hex key in production.');
}
const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(48).toString('hex');
const SESSION_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const schoolIdentity = getSchoolIdentity();

const app = express();
const PORT = process.env.PORT || 3000;
app.locals.schoolIdentity = schoolIdentity;
app.locals.schoolName = schoolIdentity.name;
app.locals.schoolLoginName = schoolIdentity.loginName;
app.locals.schoolAbbreviation = schoolIdentity.abbreviation;
app.locals.schoolAddress = schoolIdentity.address;
app.locals.schoolPoBox = schoolIdentity.poBox;
app.locals.schoolTown = schoolIdentity.town;
app.locals.schoolCountry = schoolIdentity.country;
app.locals.schoolMotto = schoolIdentity.motto;
app.locals.schoolPhone = schoolIdentity.phone;
app.locals.schoolEmail = schoolIdentity.email;
app.locals.schoolCrest = schoolIdentity.crestPath;
// Vercel terminates HTTPS at its edge proxy. Trust its forwarded protocol so
// same-origin checks compare against the public HTTPS origin and secure
// cookies/session handling see the original request scheme.
app.set('trust proxy', process.env.VERCEL || process.env.TRUST_PROXY === '1' ? 1 : false);
app.locals.sessionIdleTimeoutMs = SESSION_IDLE_TIMEOUT_MS;

app.get('/healthz', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  } catch (_error) {
    res.status(503).json({ status: 'unavailable' });
  }
});

// Immutable static caching is only safe when the URL changes with the file.
// Hash source assets so deployments with fixed filesystem timestamps still bust browser caches.
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const PDFJS_VERSION = require('pdfjs-dist/package.json').version;
app.locals.pdfjsStaticPath = `/static/pdfjs/${PDFJS_VERSION}`;
const assetVersionHash = crypto.createHash('sha256');
for (const file of ['css/style.css', 'css/learning.css', 'css/curriculum-workspace.css', 'css/exams.css', 'css/scheme-review.css', 'css/leave-mobile.css', 'js/app.js', 'js/global-search.js', 'js/learning-assignment-form.js', 'js/learning-hub-preview.js', 'js/scheme-pdf-preview.js', 'js/live-classroom.js', 'v2/css/tokens.css', 'v2/css/app.css', 'v2/css/migrated.css', 'v2/js/app.js', 'v2/js/live-data.js', 'v2/js/workspace-tools.js']) {
  assetVersionHash.update(file).update('\0');
  try { assetVersionHash.update(fs.readFileSync(path.join(PUBLIC_DIR, file))); }
  catch { assetVersionHash.update('missing'); }
  assetVersionHash.update('\0');
}
app.locals.assetVersion = assetVersionHash.digest('hex').slice(0, 16);

// Security
const supabaseConnectOrigin = (() => {
  try { return new URL(process.env.SUPABASE_URL).origin; }
  catch (_) { return null; }
})();
app.use(helmet({
  referrerPolicy: { policy: 'same-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", 'blob:'],
      // PDF forms send signed uploads directly to private Supabase Storage,
      // so allow only the configured project origin.
      connectSrc: [
        "'self'",
        ...(supabaseConnectOrigin ? [supabaseConnectOrigin] : []),
        'https://api.realtime.cloudflare.com',
        'wss://api.realtime.cloudflare.com',
        'wss://realtime.cloudflare.com'
      ],
      workerSrc: ["'self'", 'blob:'],
      // Inline PDF viewers need both frame-src and object-src; object-src
      // defaults to 'none' in Helmet and Chrome then blocks the PDF plugin.
      frameSrc: ["'self'", 'https://www.youtube-nocookie.com'],
      objectSrc: ["'self'"],
      upgradeInsecureRequests: null,
    }
  },
  hsts: false,
}));
app.use(compression());
app.use(cookieParser());
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(express.json({ limit: '10mb' }));

// V2 assets use stable filenames, so keep their cache window short.
const { frontendVersionMiddleware } = require('./lib/frontend-config');
app.use(frontendVersionMiddleware);
app.use('/static/v2', express.static(path.join(PUBLIC_DIR, 'v2'), {
  maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
  etag: true,
  index: false
}));

// Static files (mounted at both /static and root for complete compatibility)
app.use('/static', express.static(PUBLIC_DIR, {
  maxAge: '1y',
  immutable: true
}));
const PDFJS_BUILD_DIR = path.dirname(require.resolve('pdfjs-dist/legacy/build/pdf.mjs'));
app.use(app.locals.pdfjsStaticPath, express.static(PDFJS_BUILD_DIR, {
  maxAge: '1y',
  immutable: true
}));
app.use(express.static(PUBLIC_DIR));

// Sessions
// Keep rolling cookie behavior while avoiding an UPDATE to the session table
// on every response. The persisted idle expiry is refreshed at most once per
// interval; this reduces write pressure without shortening the 15-minute idle
// timeout by more than the configured touch interval.
const sessionStore = new PgSession({
  pool,
  tableName: 'session',
  createTableIfMissing: false
});
const sessionTouchIntervalMs = Math.min(
  SESSION_IDLE_TIMEOUT_MS,
  Math.max(5000, Number.parseInt(process.env.SESSION_TOUCH_INTERVAL_MS || '30000', 10) || 30000)
);
const sessionTouchTimes = new Map();
function rememberSessionTouch(sid, touchedAt = Date.now()) {
  sessionTouchTimes.set(sid, touchedAt);
  if (sessionTouchTimes.size <= 10000) return;
  const staleBefore = Date.now() - SESSION_IDLE_TIMEOUT_MS;
  for (const [sessionId, timestamp] of sessionTouchTimes) {
    if (timestamp < staleBefore || sessionTouchTimes.size > 10000) sessionTouchTimes.delete(sessionId);
    if (sessionTouchTimes.size <= 8000) break;
  }
}
const originalSessionTouch = sessionStore.touch.bind(sessionStore);
sessionStore.touch = (sid, sess, callback) => {
  const now = Date.now();
  const lastTouchedAt = sessionTouchTimes.get(sid);
  if (lastTouchedAt && now - lastTouchedAt < sessionTouchIntervalMs) {
    return process.nextTick(() => callback?.());
  }
  rememberSessionTouch(sid, now);
  return originalSessionTouch(sid, sess, error => {
    if (error) sessionTouchTimes.delete(sid);
    callback?.(error);
  });
};
const originalSessionSet = sessionStore.set.bind(sessionStore);
sessionStore.set = (sid, sess, callback) => originalSessionSet(sid, sess, error => {
  if (error) sessionTouchTimes.delete(sid);
  else rememberSessionTouch(sid);
  callback?.(error);
});
app.use(session({
  store: sessionStore,
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    maxAge: SESSION_IDLE_TIMEOUT_MS,
    sameSite: 'lax'
  }
}));

// Browser form submissions must come from this site's origin. SameSite cookies
// remain enabled as defense in depth; the explicit source check covers every
// state-changing route, including login and administrative actions.
app.use(verifyRequestOrigin);

// Apply the authenticated principal to every route query for PostgreSQL RLS.
app.use((req, res, next) => {
  const user = req.session?.user || null;
  runWithSecurityContext(user, () => {
    // Anonymous submissions must not be correlated with the authenticated sender.
    const isAnonymousMessageSubmission = req.method === 'POST'
      && ['/feedback', '/messages'].includes(req.path);
    if (user && AUDITED_WRITE_METHODS.has(req.method) && !isAnonymousMessageSubmission) {
      const originalEnd = res.end;
      let auditPending = false;
      res.end = function (...args) {
        if (auditPending || res.statusCode >= 400 || isRequestAuditRecorded()) {
          return originalEnd.apply(this, args);
        }

        auditPending = true;
        const startedAt = performance.now();
        let outcome = 'success';
        logAudit(user.id, 'SYSTEM_ACTIVITY', 'system_activity', null, null, {
          method: req.method,
          route: getAuditRoute(req),
          status: res.statusCode
        }).then(() => {
          metric('system.activity_audit.logged', 1, { outcome });
        }).catch(error => {
          outcome = 'error';
          metric('system.activity_audit.logged', 1, { outcome });
          console.error('Unable to record system activity audit:', error.message);
        }).finally(() => {
          metric('system.activity_audit.duration_ms', performance.now() - startedAt, { outcome });
          originalEnd.apply(res, args);
        });

        return this;
      };
    }

    next();
  });
});

// Never let a browser restore an authenticated page from its back-forward
// cache after sign out. Static assets remain cacheable (mounted above).
app.use((req, res, next) => {
  if (req.path.startsWith('/static/') || req.path.startsWith('/uploads/')) return next();
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// Unacknowledged users can only review the notice, acknowledge it, or sign out.
// This also protects routes that do not use requireAuth, such as private uploads.
app.use((req, res, next) => {
  const user = req.session?.user;
  const path = req.originalUrl.split('?')[0];
  const allowed = ['/login', '/logout', '/privacy', '/privacy/accept'];
  if (!user || user.privacy_notice_version
      || allowed.includes(path) || path.startsWith('/static/')) {
    return next();
  }
  return res.redirect('/privacy/accept');
});

// A temporary password locks the whole site except the change form, privacy
// acknowledgement, logout and public login/static assets. This also covers
// routes without requireAuth.
app.use((req, res, next) => {
  const path = req.originalUrl.split('?')[0];
  const allowed = ['/login', '/logout', '/privacy/accept', '/accounts/change-password'];
  if (req.session?.user?.must_change_password
      && !allowed.includes(path)
      && !path.startsWith('/static/')
      && !path.startsWith('/uploads/')) {
    return res.redirect('/accounts/change-password');
  }
  next();
});

// Curriculum source files contain the full scheme; teaching staff must use
// the week-gated lesson workspace instead of downloading future lessons.
app.use('/uploads/curriculum', (req, res, next) => {
  const role = req.session?.user?.role;
  if (['teacher', 'senior_teacher'].includes(role)) return res.sendStatus(404);
  if (path.extname(req.path).toLowerCase() === '.csv' && role !== 'developer') return res.sendStatus(404);
  next();
});

app.use('/uploads/scheme-work', (req, res) => res.sendStatus(404));

// Uploaded learner and curriculum files are private school records. Require an
// authenticated, fully onboarded session before serving legacy upload paths.
app.use('/uploads', async (req, res, next) => {
  if (!req.session?.user || req.session.user.must_change_password) return res.sendStatus(404);
  try {
    const storedPath = `/uploads${req.path}`;
    const file = await fileStorage.downloadPath(storedPath);
    if (!file) return res.sendStatus(404);
    res.setHeader('Cache-Control', 'private, no-store');
    res.type(file.contentType);
    return res.send(file.buffer);
  } catch (error) {
    return next(error);
  }
});

app.get('/api/cron/academic-calendar', async (req, res) => {
  if (!isAuthorizedCronRequest(req)) return res.sendStatus(401);
  try {
    const result = await runAcademicCalendarAutomation();
    return res.json({ status: 'ok', processedYears: result.processedYears });
  } catch (_error) {
    return res.status(500).json({ status: 'error' });
  }
});

app.get('/api/cron/records-of-work-weekly', async (req, res) => {
  if (!isAuthorizedCronRequest(req)) return res.sendStatus(401);
  try {
    const result = await require('./lib/weekly-record-submission').runWeeklyRecordSubmissions();
    return res.json({ status: 'ok', ...result });
  } catch (error) {
    console.error('Weekly Record of Work submission failed', error);
    return res.status(500).json({ status: 'error' });
  }
});

app.get('/api/cron/database-backup', async (req, res) => {
  if (!isAuthorizedCronRequest(req)) return res.sendStatus(401);
  const kind = ['daily', 'weekly'].includes(req.query.kind) ? req.query.kind : null;
  if (!kind) return res.status(400).json({ status: 'invalid backup kind' });
  try {
    const backup = await require('./lib/backup-service').createBackup({ kind });
    return res.json({ status: 'ok', filename: backup.filename, sizeBytes: backup.sizeBytes });
  } catch (_error) {
    return res.status(500).json({ status: 'error' });
  }
});

app.get('/api/cron/scheme-pdf-retention', async (req, res) => {
  if (!isAuthorizedCronRequest(req)) return res.sendStatus(401);
  try {
    const result = await require('./lib/scheme-pdf-retention').purgeSupersededSchemePdfs();
    return res.json({ status: 'ok', ...result });
  } catch (error) {
    console.error('Scheme PDF retention job failed', error);
    return res.status(500).json({ status: 'error' });
  }
});

app.get('/api/cron/curriculum-csv-retention', async (req, res) => {
  if (!isAuthorizedCronRequest(req)) return res.sendStatus(401);
  try {
    const result = await require('./lib/curriculum-csv-retention').purgeSupersededCurriculumCsvs();
    return res.json({ status: 'ok', ...result });
  } catch (error) {
    console.error('Curriculum CSV retention job failed', error);
    return res.status(500).json({ status: 'error' });
  }
});

app.get('/api/cron/learning-resource-retention', async (req, res) => {
  if (!isAuthorizedCronRequest(req)) return res.sendStatus(401);
  try {
    const result = await require('./lib/learning-resource-retention').purgeExpiredAssignmentImages();
    return res.json({ status: 'ok', ...result });
  } catch (error) {
    console.error('Learning resource image retention job failed', error);
    return res.status(500).json({ status: 'error' });
  }
});

// Template engine
const env = nunjucks.configure(path.join(__dirname, 'views'), {
  autoescape: true,
  express: app,
  noCache: process.env.NODE_ENV !== 'production'
});

const { FrontendLoader } = require('./lib/frontend-loader');
const { buildV2Navigation } = require('./lib/v2-navigation');
env.loaders = [new FrontendLoader({
  v2Dir: path.join(__dirname, 'views-v2'),
  noCache: process.env.NODE_ENV !== 'production'
})];
env.addGlobal('v2nav', buildV2Navigation);

// Template filters
const { renderIcon } = require('./lib/icons');
env.addGlobal('icon', renderIcon);

// DEC-044: KICD extra fields are JSON arrays of exact source lines. Render
// each line separately; never join them with semicolons.
env.addFilter('lines', (value) => {
  if (Array.isArray(value)) return value.map(line => String(line));
  if (value == null || value === '') return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(line => String(line));
  } catch (_) { /* legacy text */ }
  return String(value).split(';').map(part => part.trim()).filter(Boolean);
});

env.addFilter('date', (str, format) => {
  if (!str) return '';
  const d = new Date(str);
  if (format === 'short') return d.toLocaleDateString('en-KE', { day: '2-digit', month: 'short', year: 'numeric' });
  if (format === 'long') return d.toLocaleDateString('en-KE', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  return d.toLocaleDateString('en-KE');
});

env.addFilter('dateTime', (str) => {
  if (!str) return '';
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-KE', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    timeZone: 'Africa/Nairobi'
  }).format(d);
});

env.addFilter('currency', (num) => {
  if (num == null) return 'KES 0.00';
  return 'KES ' + Number(num).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
});

env.addFilter('capitalize', (str) => {
  if (!str) return '';
  return str.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
});

env.addFilter('truncate', (str, len) => {
  if (!str) return '';
  len = len || 50;
  return str.length > len ? str.substring(0, len) + '...' : str;
});

env.addFilter('max', (arr) => {
  if (Array.isArray(arr)) return Math.max(...arr);
  return arr;
});

env.addFilter('min', (arr) => {
  if (Array.isArray(arr)) return Math.min(...arr);
  return arr;
});
env.addFilter('gradeLabel', gradeLabel);

// Global template variables
app.use(async (req, res, next) => {
  res.locals.user = req.session?.user || null;
  res.locals.currentPath = req.path;
  res.locals.schoolName = schoolIdentity.name;
  res.locals.schoolLoginName = schoolIdentity.loginName;
  res.locals.schoolAbbreviation = schoolIdentity.abbreviation;
  res.locals.schoolAddress = schoolIdentity.address;
  res.locals.schoolPoBox = schoolIdentity.poBox;
  res.locals.schoolTown = schoolIdentity.town;
  res.locals.schoolCountry = schoolIdentity.country;
  res.locals.schoolMotto = schoolIdentity.motto;
  res.locals.schoolPhone = schoolIdentity.phone;
  res.locals.schoolEmail = schoolIdentity.email;
  res.locals.schoolCrest = schoolIdentity.crestPath;
  res.locals.year = getCurrentSchoolYear();
  res.locals.currentYear = getCurrentSchoolYear();
  // Mobile back control: parent path of the current page, falling back home.
  const segments = req.path.split('/').filter(Boolean);
  segments.pop();
  let back = segments.length ? '/' + segments.join('/') : '/dashboard';
  // Some parent paths are not real index pages — send them to a valid screen.
  if (/^\/exams\/[^/]+\/report-card/.test(req.path)) back = '/exams/my-results';
  else if (/^\/exams\/[^/]+\/results/.test(req.path)) back = '/exams';
  res.locals.backHref = back;

  if (req.session?.user) {
    if (req.path.startsWith('/api/')) {
      res.locals.unreadSections = [];
      res.locals.notificationCounts = {};
      res.locals.userPrivileges = [];
      return next();
    }
    const deferredShellStateRoute = /^\/dashboard\/?$/.test(req.path)
      || /^\/curriculum\/assistant\/?$/.test(req.path);
    if (deferredShellStateRoute) {
      // These page handlers already run inside a request transaction. Defer
      // shell state until that transaction starts so it shares its DB checkout.
      let shellStatePromise;
      req.loadShellState = () => {
        if (!shellStatePromise) {
          const sectionMatch = req.path.split('/')[1];
          const notificationSection = req.path.startsWith('/dev/support') ? 'support' : sectionMatch;
          const sectionToRead = req.method === 'GET' ? notificationSection : null;
          shellStatePromise = getUserShellState(req.session.user.id, sectionToRead)
            .then(shellState => {
              res.locals.unreadSections = shellState.unreadSections;
              res.locals.notificationCounts = shellState.notificationCounts;
              res.locals.userPrivileges = shellState.privileges;
            })
            .catch(() => {
              res.locals.unreadSections = [];
              res.locals.notificationCounts = {};
              res.locals.userPrivileges = [];
            });
        }
        return shellStatePromise;
      };
      res.locals.unreadSections = [];
      res.locals.notificationCounts = {};
      res.locals.userPrivileges = [];
      return next();
    }
    // Assistant option data is a JSON request. Its shell badges are not
    // consumed by the client, so avoid an extra notification/privilege query.
    if (/^\/curriculum\/assistant\/options\/?$/.test(req.path)) {
      res.locals.unreadSections = [];
      res.locals.notificationCounts = {};
      res.locals.userPrivileges = [];
      return next();
    }
    try {
      const sectionMatch = req.path.split('/')[1];
      const notificationSection = req.path.startsWith('/dev/support') ? 'support' : sectionMatch;
      const sectionToRead = req.method === 'GET' ? notificationSection : null;
      const shellState = await getUserShellState(req.session.user.id, sectionToRead);
      res.locals.unreadSections = shellState.unreadSections;
      res.locals.notificationCounts = shellState.notificationCounts;
      res.locals.userPrivileges = shellState.privileges;
    } catch (e) {
      res.locals.unreadSections = [];
      res.locals.notificationCounts = {};
      res.locals.userPrivileges = [];
    }
  } else {
    res.locals.unreadSections = [];
    res.locals.notificationCounts = {};
    res.locals.userPrivileges = [];
  }
  next();
});

// Routes
const authRoutes = require('./routes/auth');
const dashboardRoutes = require('./routes/dashboard');
const learnerRoutes = require('./routes/learners');
const staffRoutes = require('./routes/staff');
const classRoutes = require('./routes/classes');
const attendanceRoutes = require('./routes/attendance');
const curriculumRoutes = require('./routes/curriculum');
const examRoutes = require('./routes/exams');
const financeRoutes = require('./routes/finance');
const mpesaRoutes = require('./routes/mpesa');
const libraryRoutes = require('./routes/library');
const leaveRoutes = require('./routes/leave');
const feedbackRoutes = require('./routes/feedback');
const complaintsRoutes = require('./routes/complaints');
const timetableRoutes = require('./routes/timetable');
const schemesRoutes = require('./routes/schemes');
const lessonPlansRoutes = require('./routes/lesson-plans');
const payrollRoutes = require('./routes/payroll');
const auditRoutes = require('./routes/audit');
const pilotRoutes = require('./routes/pilot');
const devRoutes = require('./routes/dev');
const welfareRoutes = require('./routes/welfare');
const diaryRoutes = require('./routes/diary');
const accountResetRoutes = require('./routes/account-reset');
const messagesRoutes = require('./routes/messages');
const supportRoutes = require('./routes/support');
const academicCalendarRoutes = require('./routes/academic-calendar');
const notificationRoutes = require('./routes/notifications');
const learningRoutes = require('./routes/learning');
const learningCourseRoutes = require('./routes/learning-courses');
const liveClassroomRoutes = require('./routes/live-classrooms');
const globalSearchRoutes = require('./routes/global-search');

app.use('/', authRoutes);
app.use('/dashboard', dashboardRoutes);
app.use('/learners', learnerRoutes);
app.use('/staff', staffRoutes);
app.use('/classes', classRoutes);
app.use('/attendance', attendanceRoutes);
app.use('/curriculum', curriculumRoutes);
app.use('/exams', examRoutes);
app.use('/finance/mpesa', mpesaRoutes);
app.use('/finance', financeRoutes);
app.use('/library', libraryRoutes);
app.use('/learning', learningRoutes);
app.use('/learning', learningCourseRoutes);
app.use('/learning/live', liveClassroomRoutes);
app.use('/leave', leaveRoutes);
app.use('/feedback', feedbackRoutes);
app.use('/complaints', complaintsRoutes);
app.use('/timetable', timetableRoutes);
app.use('/schemes', schemesRoutes);
app.use('/lesson-plans', lessonPlansRoutes);
app.use('/payroll', payrollRoutes);
app.use('/audit', auditRoutes);
app.use('/pilot', pilotRoutes);
app.use('/dev', devRoutes);
app.use('/welfare', welfareRoutes);
app.use('/diary', diaryRoutes);
app.use('/accounts', accountResetRoutes);
app.use('/messages', messagesRoutes);
app.use('/support', supportRoutes);
app.use('/academic-calendar', academicCalendarRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/global-search', globalSearchRoutes);

// 404 handler
app.use((req, res) => {
  res.status(404).render('error.njk', {
    title: 'Page Not Found',
    message: 'The page you are looking for does not exist.',
    code: 404
  });
});

// Error handler
app.use((err, req, res, next) => {
  const reference = 'MRS-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
  console.error(reference, err.stack);
  if (res.headersSent || res.writableEnded) return next(err);
  if (req.accepts('json') && !req.accepts('html')) {
    return res.status(500).json({
      error: process.env.NODE_ENV === 'production'
        ? `An unexpected error occurred. Quote reference ${reference} when contacting the school office.`
        : err.message,
      reference
    });
  }
  res.status(500).render('error.njk', {
    title: 'Server Error',
    message: process.env.NODE_ENV === 'production'
      ? `An unexpected error occurred. Quote reference ${reference} when contacting the school office.`
      : `${err.message} (reference ${reference})`,
    code: 500,
    reference
  });
});

// Start server (unless running tests)
if (process.env.NODE_ENV !== 'test' && !process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`MRS School System running on http://localhost:${PORT}`);
    startAcademicCalendarScheduler();
  });
}

module.exports = app;
