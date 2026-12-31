const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll, authQuery, authQueryOne, transactionHandler } = require('../db/connection');
const { requireAuth, requireRole } = require('../middleware/auth');
const { curriculumGradesForSection } = require('../lib/school-sections');
const { getCurrentSchoolYear } = require('../lib/school-year');
const { isMpesaConfigured } = require('../lib/mpesa-daraja');
const { metric } = require('@vercel/functions');

async function getTeacherDashboardData(userId) {
  const startedAt = performance.now();
  let outcome = 'error';

  try {
    const data = await queryOne(
      `SELECT
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'class_id', slot.class_id,
             'subject_id', slot.subject_id,
             'subject_name', slot.subject_name,
             'class_name', slot.class_name,
             'start_time', slot.start_time,
             'end_time', slot.end_time
           ) ORDER BY slot.start_time)
           FROM (
             SELECT ts.class_id, ts.subject_id, s.name AS subject_name, c.name AS class_name,
                    TO_CHAR(ts.start_time, 'HH24:MI') AS start_time,
                    TO_CHAR(ts.end_time, 'HH24:MI') AS end_time
             FROM timetable_slots ts
             JOIN classes c ON c.id = ts.class_id
             JOIN subjects s ON s.id = ts.subject_id
             WHERE ts.teacher_id = $1
               AND ts.day_of_week = EXTRACT(ISODOW FROM CURRENT_DATE)::int
           ) slot
         ), '[]'::jsonb) AS timetable,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'id', attendance_class.id,
             'name', attendance_class.name,
             'taken_today', attendance_class.taken_today
           ) ORDER BY attendance_class.grade, attendance_class.name)
           FROM (
             SELECT c.id, c.name, c.grade,
                    EXISTS (
                      SELECT 1 FROM attendance_registers ar
                      WHERE ar.class_id = c.id AND ar.date = CURRENT_DATE
                    ) AS taken_today
             FROM classes c
             WHERE c.class_teacher_id = $1
           ) attendance_class
         ), '[]'::jsonb) AS attendance_to_take,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'exam_id', marks.exam_id,
             'exam_name', marks.exam_name,
             'year', marks.year,
             'term', marks.term,
             'class_id', marks.class_id,
             'class_name', marks.class_name,
             'subject_id', marks.subject_id,
             'subject_name', marks.subject_name,
             'total_learners', marks.total_learners,
             'marks_entered', marks.marks_entered
           ) ORDER BY marks.year DESC, marks.term DESC, marks.class_name, marks.subject_name)
           FROM (
             SELECT e.id AS exam_id, e.name AS exam_name, e.year, e.term,
                    c.id AS class_id, c.name AS class_name,
                    s.id AS subject_id, s.name AS subject_name,
                    COUNT(DISTINCT learner.id)::int AS total_learners,
                    COUNT(DISTINCT mark.learner_id)::int AS marks_entered
             FROM class_subjects cs
             JOIN classes c ON c.id = cs.class_id
             JOIN subjects s ON s.id = cs.subject_id
             JOIN exams e ON e.status = 'active'
             JOIN learners learner ON learner.class_id = c.id AND learner.status = 'active'
             LEFT JOIN marks mark
               ON mark.exam_id = e.id
              AND mark.class_id = c.id
              AND mark.subject_id = s.id
              AND mark.learner_id = learner.id
             WHERE (c.class_teacher_id = $1 OR cs.teacher_id = $1 OR EXISTS (
               SELECT 1 FROM teacher_subjects assignment
               WHERE assignment.teacher_id = $1
                 AND assignment.subject_id = s.id
                 AND assignment.grade = c.grade
             ))
             GROUP BY e.id, e.name, e.year, e.term, c.id, c.name, s.id, s.name
             HAVING COUNT(DISTINCT mark.learner_id) < COUNT(DISTINCT learner.id)
             ORDER BY e.year DESC, e.term DESC, c.name, s.name
             LIMIT 8
           ) marks
         ), '[]'::jsonb) AS marks_to_enter,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'leave_type', request.leave_type,
             'start_date', request.start_date,
             'end_date', request.end_date,
             'status', request.status
           ) ORDER BY request.created_at DESC)
           FROM (
             SELECT leave_type, start_date, end_date, status, created_at
             FROM leave_requests
             WHERE staff_id = $1
             ORDER BY created_at DESC
             LIMIT 5
           ) request
         ), '[]'::jsonb) AS leave_requests`,
      [userId]
    );

    outcome = 'success';
    return {
      timetable: data.timetable,
      attendanceToTake: data.attendance_to_take,
      marksToEnter: data.marks_to_enter,
      leaveRequests: data.leave_requests
    };
  } finally {
    metric('dashboard.teacher_data.loaded', 1, { outcome });
    metric('dashboard.teacher_data.duration_ms', performance.now() - startedAt, { outcome });
  }
}

async function getAcademicApprovalCounts() {
  const row = await queryOne(
    `SELECT
       (SELECT COUNT(*) FROM curriculum_sources
        WHERE status = 'pending' AND COALESCE(archived, FALSE) = FALSE)::int AS curriculum_designs,
       (SELECT COUNT(*) FROM curriculum_candidates WHERE status = 'pending')::int AS curriculum_items,
       (SELECT COUNT(*) FROM curriculum_scheme_documents WHERE status = 'pending')::int AS scheme_pdfs,
       (SELECT COUNT(*) FROM schemes
        WHERE status IN ('submitted', 'pending_approval') AND COALESCE(archived, FALSE) = FALSE)::int AS schemes,
       (SELECT COUNT(*) FROM lesson_plans
        WHERE status = 'submitted' AND COALESCE(archived, FALSE) = FALSE)::int AS records_of_work`
  );
  return {
    curriculumDesigns: Number(row?.curriculum_designs || 0),
    curriculumItems: Number(row?.curriculum_items || 0),
    schemePdfs: Number(row?.scheme_pdfs || 0),
    schemes: Number(row?.schemes || 0),
    recordsOfWork: Number(row?.records_of_work || 0)
  };
}

async function getHeadTeacherDashboardData() {
  const startedAt = performance.now();
  let outcome = 'error';

  try {
    const [coverage, pendingLeave, activeExams, academicApprovals, reportClass] = await Promise.all([
      queryOne(
        `SELECT COUNT(DISTINCT item.id)::int AS total,
                COUNT(DISTINCT item.id) FILTER (WHERE coverage.id IS NOT NULL)::int AS covered
         FROM curriculum_items item
         LEFT JOIN coverage_entries coverage
           ON coverage.sub_strand_id = item.id
          AND COALESCE(coverage.archived, FALSE) = FALSE
         WHERE item.item_type = 'sub_strand'
           AND item.approved_at IS NOT NULL
           AND item.superseded_at IS NULL
           AND COALESCE(item.archived, FALSE) = FALSE`
      ),
      queryAll(
        `SELECT lr.leave_type, lr.start_date, lr.end_date,
                p.full_name AS staff_name, p.role AS staff_role
         FROM leave_requests lr
         JOIN profiles p ON p.id = lr.staff_id
         WHERE lr.status = 'pending'
         ORDER BY lr.created_at ASC
         LIMIT 5`
      ),
      queryAll(
        `SELECT id, name, year, term, max_marks
         FROM exams
         WHERE status = 'active'
         ORDER BY year DESC, term DESC, created_at DESC
         LIMIT 5`
      ),
      getAcademicApprovalCounts(),
      queryOne(`SELECT id FROM classes ORDER BY grade, name LIMIT 1`)
    ]);

    const total = Number(coverage?.total || 0);
    const covered = Number(coverage?.covered || 0);
    outcome = 'success';
    return {
      coverageSummary: {
        covered,
        total,
        percentage: total ? Math.round((covered / total) * 100) : 0
      },
      pendingLeave,
      activeExams,
      academicApprovals,
      reportClassId: reportClass?.id || null
    };
  } finally {
    metric('dashboard.head_teacher_data.loaded', 1, { outcome });
    metric('dashboard.head_teacher_data.duration_ms', performance.now() - startedAt, { outcome });
  }
}

// Whole-school curriculum coverage by subject. Uses the same approved
// sub-strands and coverage entries as /curriculum/dashboard, aggregated per
// subject so leadership can see progress at a glance.
async function getSubjectProgress() {
  const rows = (await authQuery(
    `SELECT item.subject AS name,
            COUNT(DISTINCT item.id)::int AS total,
            COUNT(DISTINCT item.id) FILTER (WHERE coverage.id IS NOT NULL)::int AS covered,
            COUNT(DISTINCT class.id)::int AS class_count
     FROM curriculum_items item
     LEFT JOIN coverage_entries coverage
       ON coverage.sub_strand_id = item.id
      AND COALESCE(coverage.archived, FALSE) = FALSE
     LEFT JOIN subjects subject ON LOWER(subject.name) = LOWER(item.subject)
     LEFT JOIN class_subjects allocation ON allocation.subject_id = subject.id
     LEFT JOIN classes class ON class.id = allocation.class_id
     WHERE item.item_type = 'sub_strand'
       AND item.approved_at IS NOT NULL
       AND item.superseded_at IS NULL
       AND COALESCE(item.archived, FALSE) = FALSE
     GROUP BY item.subject
     ORDER BY item.subject`
  )).rows;

  return rows.map(row => {
    const total = Number(row.total || 0);
    const covered = Number(row.covered || 0);
    return {
      name: row.name,
      total,
      covered,
      classCount: Number(row.class_count || 0),
      percentage: total ? Math.round((covered / total) * 100) : 0
    };
  });
}

async function getDirectorDashboardData() {
  const startedAt = performance.now();
  let outcome = 'error';

  try {
    const [counts, feedback, pilotReport, pendingLeave, subjectProgress, recentActivity, recentPayments] = await Promise.all([
      authQueryOne(
        `SELECT
           (SELECT COUNT(*) FROM learners WHERE status = 'active')::int AS learners,
           (SELECT COUNT(*) FROM profiles WHERE status = 'active' AND role NOT IN ('learner', 'parent'))::int AS staff,
           (SELECT COUNT(*) FROM classes)::int AS classes,
           (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE payment_date = (now() AT TIME ZONE 'Africa/Nairobi')::date) AS daily_collected,
           (SELECT COUNT(*) FROM payments WHERE payment_date = (now() AT TIME ZONE 'Africa/Nairobi')::date)::int AS daily_transactions`
      ),
      authQueryOne(
        `SELECT COUNT(*)::int AS count
         FROM feedback_submissions
         WHERE status = 'unread'`
      ),
      authQueryOne(
        `SELECT status, created_at
         FROM pilot_reports
         ORDER BY created_at DESC
         LIMIT 1`
      ),
      authQuery(
        `SELECT request.leave_type, request.start_date, request.end_date, request.reason,
                profile.full_name AS staff_name, profile.role AS staff_role
         FROM leave_requests request
         JOIN profiles profile ON profile.id = request.staff_id
         WHERE request.status = 'pending'
         ORDER BY request.created_at ASC
         LIMIT 5`
      ),
      getSubjectProgress(),
      authQuery(
        `SELECT activity.action, activity.table_name, activity.after_data, activity.created_at,
                profile.full_name AS actor_name, profile.role AS actor_role
         FROM audit_log activity
         JOIN profiles profile ON profile.id = activity.actor_id
         ORDER BY activity.created_at DESC
         LIMIT 8`
      ),
      authQuery(
        `SELECT p.amount, p.method, p.payment_date, r.receipt_no,
                learner.full_name AS learner_name, learner.admission_no,
                class.name AS class_name
         FROM payments p
         JOIN learners learner ON learner.id = p.learner_id
         LEFT JOIN classes class ON class.id = learner.class_id
         LEFT JOIN receipts r ON r.payment_id = p.id
         ORDER BY p.payment_date DESC, p.created_at DESC
         LIMIT 5`
      )
    ]);

    outcome = 'success';
    return {
      counts: counts || { learners: 0, staff: 0, classes: 0 },
      dailyCollection: Number(counts?.daily_collected || 0),
      dailyTransactionCount: Number(counts?.daily_transactions || 0),
      pendingFeedbackCount: Number(feedback?.count || 0),
      pilotReport,
      pendingLeave: pendingLeave.rows,
      subjectProgress,
      recentActivity: recentActivity.rows,
      recentPayments: recentPayments.rows
    };
  } finally {
    metric('dashboard.director_data.loaded', 1, { outcome });
    metric('dashboard.director_data.duration_ms', performance.now() - startedAt, { outcome });
  }
}

router.get('/children/:id', requireAuth, requireRole('parent'), async (req, res, next) => {
  try {
    const learner = await queryOne(
      `SELECT l.id, l.full_name, l.admission_no, c.name AS class_name,
              COALESCE((SELECT SUM(fs.amount) FROM fee_structures fs WHERE fs.class_id=l.class_id AND fs.year=$2),0) AS total_fee,
              COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.learner_id=l.id AND EXTRACT(YEAR FROM p.payment_date)=$2),0) AS total_paid
       FROM learners l
       JOIN learner_guardians lg ON lg.learner_id=l.id
       JOIN guardians g ON g.id=lg.guardian_id
       LEFT JOIN classes c ON c.id=l.class_id
       WHERE l.id=$1 AND g.user_id=$3 AND l.status='active'`,
      [req.params.id, getCurrentSchoolYear(), req.session.user.id]
    );
    if (!learner) return res.status(404).render('error.njk', { title: 'Learner not found', message: 'This learner is not linked to your parent account.', code: 404 });
    learner.balance = Math.max(0, Number(learner.total_fee) - Number(learner.total_paid));
    const [payments, attendance, recentAttendance, reportCards] = await Promise.all([
      queryAll(`SELECT p.payment_date,p.amount,p.method,p.reference,r.receipt_no
        FROM payments p LEFT JOIN receipts r ON r.payment_id=p.id
        WHERE p.learner_id=$1 ORDER BY p.payment_date DESC,p.created_at DESC LIMIT 12`, [learner.id]),
      queryOne(`SELECT COUNT(*) AS total,COUNT(*) FILTER (WHERE ar.status='present') AS present
        FROM attendance_records ar JOIN attendance_registers ag ON ag.id=ar.register_id WHERE ar.learner_id=$1 AND EXTRACT(YEAR FROM ag.date)=$2`, [learner.id, getCurrentSchoolYear()]),
      queryAll(`SELECT ag.date,ar.status FROM attendance_records ar JOIN attendance_registers ag ON ag.id=ar.register_id
        WHERE ar.learner_id=$1 ORDER BY ag.date DESC LIMIT 5`, [learner.id]),
      queryAll(`SELECT e.id,e.name,e.term,e.year,e.assessment_stage,COUNT(m.id) AS marked,
          ROUND(AVG(m.score / NULLIF(e.max_marks,0) * 100),1) AS average
        FROM exams e JOIN marks m ON m.exam_id=e.id
        WHERE m.learner_id=$1
        GROUP BY e.id ORDER BY e.year DESC,e.term DESC,e.created_at DESC LIMIT 6`, [learner.id])
    ]);
    learner.attendance = { total: Number(attendance?.total || 0), present: Number(attendance?.present || 0) };
    return res.render('dashboard/parent-learner.njk', { title: learner.full_name, learner, year: getCurrentSchoolYear(), payments, recentAttendance, reportCards });
  } catch (error) { next(error); }
});

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const user = req.session.user;
    const role = user.role || 'guest';
    const stats = {};
    const extraData = {};
    let quickLinks = [];

    if (role === 'director') {
      Object.assign(extraData, await getDirectorDashboardData());
      quickLinks = [
        { title: 'School overview', desc: 'School-wide metrics and decisions', url: '/dashboard', icon: 'home' },
        { title: 'Attendance', desc: 'Take registers and review attendance', url: '/attendance', icon: 'attendance' },
        { title: 'Learning', desc: 'Manage learning resources and courses', url: '/learning', icon: 'book' },
        { title: 'Staff and learners', desc: 'Manage school people and records', url: '/staff', icon: 'staff' },
        { title: 'Finance', desc: 'Fees, payments and financial reports', url: '/finance', icon: 'finance' },
        { title: 'Welfare', desc: 'Manage staff welfare', url: '/welfare', icon: 'wallet' },
        { title: 'Timetable', desc: 'Manage school timetables', url: '/timetable', icon: 'timetable' },
        { title: 'Library', desc: 'Manage lending and library records', url: '/library', icon: 'book' },
        { title: 'Support', desc: 'Open school support requests', url: '/support', icon: 'help' }
      ];
    } else if (role === 'head_teacher') {
      Object.assign(extraData, await getHeadTeacherDashboardData());
    } else if (role === 'deputy') {
      const activeExams = await queryOne('SELECT COUNT(*)::int AS count FROM exams WHERE status = \'active\'');
      const classesCount = await queryOne('SELECT COUNT(*)::int AS count FROM classes');
      quickLinks = [
        { title: 'School overview', desc: 'View school-wide statistics', url: '/dashboard', icon: 'home' },
        { title: 'Coverage dashboard', desc: 'View curriculum coverage overview', url: '/curriculum/dashboard', icon: 'dashboard' },
        { title: 'Examinations & rubrics', desc: 'Marks oversight and results', url: '/exams', icon: 'results' },
        { title: 'Results & reports', desc: 'View published reports', url: '/exams/my-results', icon: 'award' }
      ];
      Object.assign(stats, {
        'Active Exams': activeExams?.count || 0,
        'Total Classes': classesCount?.count || 0
      });
      const academicApprovals = await getAcademicApprovalCounts();
      const subjectProgress = await getSubjectProgress();
      extraData.academicApprovals = academicApprovals;
      extraData.subjectProgress = subjectProgress;
    } else if (role === 'secretary') {
      quickLinks = [
        { title: 'New admission', desc: 'Start or continue a learner application', url: '/learners/admit', icon: 'admissions' },
        { title: 'Pending admissions', desc: 'Resume saved drafts and review submitted records', url: '/learners/admissions', icon: 'learners' },
        { title: 'Record fee payment', desc: 'Enter a payment and download its receipt', url: '/finance/payments/record', icon: 'payments' },
        { title: 'Payments list', desc: 'Find payments and re-download receipts', url: '/finance/payments', icon: 'receipt' },
        { title: 'Daily attendance register', desc: 'Open and download the school register', url: '/attendance/daily-register', icon: 'calendar' },
        { title: 'Finance reports', desc: 'View and download collection reports', url: '/finance/reports', icon: 'reports' }
      ];
    } else if (role === 'accountant') {
      quickLinks = [
        { title: 'Fee Structures', desc: 'Manage fee structures by class and term', url: '/finance', icon: 'finance' },
        { title: 'Payments', desc: 'View and record payments', url: '/finance/payments', icon: 'payments' },
        { title: 'Receipts', desc: 'Issue and manage receipts', url: '/finance/receipts', icon: 'receipt' },
        { title: 'Balances', desc: 'Outstanding balances per learner', url: '/finance/balances', icon: 'balances' }
      ];
    } else if (role === 'teacher') {
      quickLinks = [
        { title: 'Assignments & Homework', desc: 'Create work and review submissions', url: '/learning/assignments', icon: 'book' },
        { title: 'Free Courses', desc: 'Build and share enrichment courses', url: '/learning/courses/manage', icon: 'curriculum' },
        { title: 'Attendance', desc: 'Take a class register', url: '/attendance', icon: 'attendance' },
        { title: 'Marks', desc: 'Record exam scores', url: '/exams', icon: 'results' },
        { title: 'Timetable', desc: 'View your teaching schedule', url: '/timetable', icon: 'clock' },
        { title: 'Library', desc: 'View books issued to you', url: '/library', icon: 'book' }
      ];
      Object.assign(extraData, await getTeacherDashboardData(user.id));
    } else if (role === 'learner') {
      quickLinks = [
        { title: 'Assignments & Homework', desc: 'View and submit work from your teachers', url: '/learning/assignments', icon: 'book' },
        { title: 'Free Courses', desc: 'Explore independent learning and practice', url: '/learning/courses', icon: 'curriculum' },
        { title: 'My Exam Results', desc: 'View end of term marks and progress', url: '/exams/my-results', icon: 'results' },
        { title: 'My Attendance', desc: 'Personal attendance record this term', url: '/attendance/learner/me', icon: 'calendar' },
        { title: 'Class Timetable', desc: 'Weekly schedule of subjects & lessons', url: '/timetable', icon: 'clock' },
        { title: 'Fee Status', desc: 'Fee balance and payment history', url: '/finance/my-statement', icon: 'money' },
        { title: 'My Complaints', desc: 'Submit and track concerns or inquiries', url: '/complaints', icon: 'complaints' }
      ];

      try {
        const learner = await queryOne(
          `SELECT l.*, c.name AS class_name FROM learners l LEFT JOIN classes c ON c.id = l.class_id WHERE l.user_id = $1`,
          [user.id]
        );
        if (learner) {
          extraData.learner = learner;
          stats['Admission No'] = learner.admission_no || '—';
          stats['Class'] = learner.class_name || 'Unassigned';
          const results = await queryAll(
            `SELECT m.score, m.grade, s.name AS subject_name, e.name AS exam_name,
                    e.max_marks, e.term, e.year
             FROM marks m
             JOIN subjects s ON s.id = m.subject_id
             JOIN exams e ON e.id = m.exam_id
             WHERE m.learner_id = $1
             ORDER BY e.year DESC, e.term DESC, m.created_at DESC`,
            [learner.id]
          );
          extraData.recentResults = results.slice(0, 5);
        }
      } catch (e) {
        console.warn('Learner data failed:', e.message);
      }
    } else if (role === 'parent') {
      quickLinks = [
        { title: 'Academic Performance', desc: 'Exam reports and teacher feedback', url: '/exams/my-results', icon: 'results' },
        { title: 'Teacher Diary', desc: 'Messages and announcements from teachers', url: '/diary', icon: 'mail' },
        { title: 'Fees & Payments', desc: 'View statements and payment receipts', url: '/finance/my-statement', icon: 'finance' },
        { title: 'Attendance Records', desc: 'Track daily learner attendance', url: '/attendance/learner/me', icon: 'calendar' },
        { title: 'Complaints & Inquiries', desc: 'Submit and track concerns with school leadership', url: '/complaints', icon: 'mail' },
        { title: 'Feedback', desc: 'Send suggestions or feedback to administration', url: '/feedback', icon: 'feedback' }
      ];

      try {
        const guardian = await queryOne(`SELECT id FROM guardians WHERE user_id = $1`, [user.id]);
        if (guardian) {
          const learners = await queryAll(
            `SELECT l.id,l.full_name,l.admission_no,c.name AS class_name,
                    COALESCE((SELECT SUM(fs.amount) FROM fee_structures fs WHERE fs.class_id=l.class_id AND fs.year=$2),0) AS total_fee,
                    COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.learner_id=l.id AND EXTRACT(YEAR FROM p.payment_date)=$2),0) AS total_paid
             FROM learners l
             JOIN learner_guardians lg ON lg.learner_id = l.id
             LEFT JOIN classes c ON c.id = l.class_id
             WHERE lg.guardian_id = $1 AND l.status = 'active'`,
            [guardian.id, getCurrentSchoolYear()]
          );
          const mpesaReady = isMpesaConfigured();
          extraData.learners = learners.map(l => ({
            ...l,
            balance: Math.max(0, Number(l.total_fee) - Number(l.total_paid)),
            mpesaReady
          }));
          extraData.recentPayments = await queryAll(
            `SELECT p.payment_date,p.amount,p.method,p.reference,r.receipt_no,l.full_name AS learner_name,l.admission_no
             FROM payments p JOIN learners l ON l.id=p.learner_id
             JOIN learner_guardians lg ON lg.learner_id=l.id
             LEFT JOIN receipts r ON r.payment_id=p.id
             WHERE lg.guardian_id=$1
             ORDER BY p.payment_date DESC,p.created_at DESC LIMIT 8`, [guardian.id]
          );
        } else {
          extraData.learners = [];
          extraData.recentPayments = [];
        }
      } catch (e) {
        console.warn('Parent data failed:', e.message);
      }
    } else if (role === 'developer') {
      quickLinks = [
        { title: 'Developer Center', desc: 'Database migrations, seeds & debug logs', url: '/dev', icon: 'dev' },
        { title: 'Audit Log', desc: 'System-wide activity and security logs', url: '/audit', icon: 'audit' },
        { title: 'Pilot Feedback', desc: 'Track pilot issues and requirements', url: '/pilot', icon: 'feedback' },
        { title: 'All Staff', desc: 'Manage user profiles and roles', url: '/staff', icon: 'users' }
      ];
    } else if (role === 'senior_teacher') {
      quickLinks = [
        { title: 'Curriculum Designs', desc: 'Review pending curriculum sources', url: '/curriculum/dashboard', icon: 'designs' },
        { title: 'Schemes of work', desc: 'Review and approve schemes', url: '/curriculum', icon: 'schemes' },
        { title: 'Lesson Plans', desc: 'Review records of work', url: '/lesson-plans', icon: 'records' },
        { title: 'Curriculum Coverage', desc: 'View subject progress', url: '/curriculum/dashboard', icon: 'coverage' }
      ];
    } else if (role === 'non_teaching_staff') {
      quickLinks = [
        { title: 'My welfare', desc: 'View welfare contributions and loans', url: '/welfare', icon: 'help' },
        { title: 'Welfare approvals', desc: 'Approve welfare requests', url: '/welfare/approvals', icon: 'help' },
        { title: 'Welfare contributions', desc: 'View contribution history', url: '/welfare/contributions', icon: 'help' }
      ];
    }

    extraData.workflowMetrics = await queryOne(
      `SELECT
         (SELECT COUNT(*)::int FROM admissions WHERE status='draft') AS draft_admissions,
         (SELECT COUNT(*)::int FROM admissions WHERE status='approved') AS admitted,
         (SELECT COUNT(*)::int FROM admissions WHERE status='draft'
           AND (COALESCE(learner_data->>'full_name','')=''
             OR COALESCE(learner_data->>'dob','')=''
             OR COALESCE(learner_data #>> '{guardian,full_name}','')=''
             OR COALESCE(learner_data #>> '{guardian,phone}','')='')) AS incomplete_admissions,
         (SELECT COUNT(*)::int FROM payments WHERE payment_date=(now() AT TIME ZONE 'Africa/Nairobi')::date) AS payments_today`
    );

    // Each role gets its own deliberate layout. generic.njk remains the safe
    // fallback for any role added without a dedicated dashboard.
    const templates = {
      director: 'dashboard/director.njk',
      deputy: 'dashboard/deputy.njk',
      secretary: 'dashboard/secretary.njk',
      accountant: 'dashboard/accountant.njk',
      learner: 'dashboard/learner.njk',
      parent: 'dashboard/parent.njk',
      developer: 'dashboard/developer.njk',
      teacher: 'dashboard/teacher.njk',
      head_teacher: 'dashboard/head-teacher.njk',
      non_teaching_staff: 'dashboard/non-teaching-staff.njk'
    };

    await req.loadShellState?.();
    res.render(templates[role] || 'dashboard/generic.njk', {
      title: `${user.role.replace(/_/g, ' ').toUpperCase()} Dashboard`,
      role,
      stats,
      quickLinks,
      extraData,
      counts: extraData.counts || {},
      pendingFeedbackCount: extraData.pendingFeedbackCount || 0,
      pilotReport: extraData.pilotReport || null,
      overview: extraData.overview || {},
      resultsSummary: extraData.resultsSummary || {},
      learningSummary: extraData.learningSummary || {},
      recentLearningAssignments: extraData.recentLearningAssignments || [],
      year: getCurrentSchoolYear(),
      timetable: extraData.timetable || [],
      attendanceToTake: extraData.attendanceToTake || [],
      marksToEnter: extraData.marksToEnter || [],
      academicApprovals: extraData.academicApprovals || null,
      subjectProgress: extraData.subjectProgress || [],
      leaveRequests: extraData.leaveRequests || [],
      coverageSummary: extraData.coverageSummary || { covered: 0, total: 0, percentage: 0 },
      pendingLeave: extraData.pendingLeave || [],
      recentActivity: extraData.recentActivity || [],
      activeExams: extraData.activeExams || [],
      reportClassId: extraData.reportClassId || null
    });
  } catch (e) {
    next(e);
  }
});

module.exports = router;
