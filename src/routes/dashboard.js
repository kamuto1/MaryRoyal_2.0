const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll, transactionHandler } = require('../db/connection');
const { requireAuth, require2FA } = require('../middleware/auth');
const { curriculumGradesForSection } = require('../lib/school-sections');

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

// Whole-school curriculum coverage by subject. Uses the same approved
// sub-strands and coverage entries as /curriculum/dashboard, aggregated per
// subject so leadership can see progress at a glance.
async function getSubjectProgress() {
  try {
    const rows = await queryAll(
      `SELECT s.id AS subject_id,
              s.name AS subject_name,
              COUNT(DISTINCT ci.id)::int AS total_sub_strands,
              COUNT(DISTINCT ce.sub_strand_id)::int AS covered_sub_strands,
              COUNT(DISTINCT cs.class_id)::int AS class_count
       FROM subjects s
       LEFT JOIN class_subjects cs ON cs.subject_id = s.id
       LEFT JOIN curriculum_items ci
         ON LOWER(ci.subject) = LOWER(s.name)
        AND ci.item_type = 'sub_strand'
        AND ci.approved_at IS NOT NULL
        AND ci.superseded_at IS NULL
       LEFT JOIN coverage_entries ce ON ce.sub_strand_id = ci.id
       GROUP BY s.id, s.name
       HAVING COUNT(DISTINCT cs.class_id) > 0 OR COUNT(DISTINCT ci.id) > 0
       ORDER BY s.name ASC`
    );
    return rows.map((row) => {
      const total = Number(row.total_sub_strands || 0);
      const covered = Number(row.covered_sub_strands || 0);
      return {
        id: row.subject_id,
        name: row.subject_name,
        total,
        covered,
        classCount: Number(row.class_count || 0),
        percentage: total > 0 ? Math.min(100, Math.round((covered / total) * 100)) : 0
      };
    });
  } catch (e) {
    console.warn('Subject progress query failed:', e.message);
    return [];
  }
}

// ---------------------------------------------------------------------------
// GET /dashboard
// ---------------------------------------------------------------------------
router.get('/', requireAuth, require2FA, transactionHandler(async (req, res) => {
  await req.loadShellState?.();
  const user = req.session.user;
  const role = user.role;

  try {
    switch (role) {
      case 'teacher':
      case 'senior_teacher':
        return await renderTeacherDashboard(req, res, user);

      case 'director':
        return await renderDirectorDashboard(req, res, user);

      case 'head_teacher':
        return await renderHeadTeacherDashboard(req, res, user);

      case 'deputy':
      case 'secretary':
      case 'accountant':
      case 'learner':
      case 'parent':
      case 'developer':
      default:
        return await renderGenericDashboard(req, res, user);
    }
  } catch (err) {
    console.error('Dashboard error:', err);
    throw err;
  }
}));

// ---------------------------------------------------------------------------
// Teacher Dashboard Handler
// ---------------------------------------------------------------------------
async function renderTeacherDashboard(req, res, user) {
  // Day of week: JS getDay() returns 0 for Sunday, 1 for Monday..5 for Friday
  const jsDay = new Date().getDay();
  const dayOfWeek = (jsDay >= 1 && jsDay <= 5) ? jsDay : 1;

  // Load the independent dashboard panels in one transaction. This avoids
  // four serial pool checkouts for each teacher page view under peak traffic.
  let timetable = [];
  let attendanceToTake = [];
  let marksToEnter = [];
  let leaveRequests = [];
  try {
    const panels = await queryOne(
      `WITH timetable AS (
         SELECT ts.*, c.name AS class_name, s.name AS subject_name
         FROM timetable_slots ts
         JOIN classes c ON c.id = ts.class_id
         JOIN subjects s ON s.id = ts.subject_id
         WHERE ts.teacher_id = $1 AND ts.day_of_week = $2
       ), attendance AS (
         SELECT c.id, c.name,
                EXISTS (
                  SELECT 1 FROM attendance_registers ar
                  WHERE ar.class_id = c.id AND ar.date = CURRENT_DATE
                ) AS taken_today,
                c.grade
         FROM classes c
         WHERE c.class_teacher_id = $1
       ), marks_to_enter AS (
         SELECT e.id AS exam_id, e.name AS exam_name, c.id AS class_id, c.name AS class_name,
                s.id AS subject_id, s.name AS subject_name,
                (SELECT COUNT(*) FROM marks m
                 WHERE m.exam_id = e.id AND m.class_id = c.id AND m.subject_id = s.id) AS marks_entered,
                (SELECT COUNT(*) FROM learners l
                 WHERE l.class_id = c.id AND l.status = 'active') AS total_learners,
                e.created_at
         FROM exams e
         JOIN classes c ON (
           c.class_teacher_id = $1 OR EXISTS (
             SELECT 1 FROM class_subjects class_assignment
             WHERE class_assignment.class_id = c.id AND class_assignment.teacher_id = $1
           )
         )
         CROSS JOIN subjects s
         WHERE e.status = 'active'
           AND (c.class_teacher_id = $1 OR EXISTS (
             SELECT 1 FROM class_subjects subject_assignment
             WHERE subject_assignment.class_id = c.id
               AND subject_assignment.subject_id = s.id
               AND subject_assignment.teacher_id = $1
           ))
           AND ($3::int[] IS NULL OR c.grade = ANY($3::int[]))
           AND EXISTS (
             SELECT 1 FROM curriculum_schemes curriculum
             WHERE curriculum.grade = c.grade
               AND LOWER(BTRIM(curriculum.subject)) = LOWER(BTRIM(s.name))
               AND curriculum.status IN ('active', 'pending_approval')
               AND curriculum.year = (
                 SELECT MAX(available.year) FROM curriculum_schemes available
                 WHERE available.grade = c.grade AND available.year <= e.year
                   AND available.status IN ('active', 'pending_approval')
               )
           )
         ORDER BY e.created_at DESC, c.name ASC
         LIMIT 6
       ), recent_leave_requests AS (
         SELECT * FROM leave_requests
         WHERE staff_id = $1
         ORDER BY created_at DESC
         LIMIT 5
       )
       SELECT
         COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.start_time) FROM timetable t), '[]'::jsonb) AS timetable,
         COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.grade, a.name) FROM attendance a), '[]'::jsonb) AS attendance_to_take,
         COALESCE((SELECT jsonb_agg(to_jsonb(m) - 'created_at' ORDER BY m.created_at DESC, m.class_name) FROM marks_to_enter m), '[]'::jsonb) AS marks_to_enter,
         COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.created_at DESC) FROM recent_leave_requests l), '[]'::jsonb) AS leave_requests`,
      [user.id, dayOfWeek, user.section ? curriculumGradesForSection(user.section) : null]
    );
    timetable = panels?.timetable || [];
    attendanceToTake = panels?.attendance_to_take || [];
    marksToEnter = panels?.marks_to_enter || [];
    leaveRequests = panels?.leave_requests || [];
  } catch (e) {
    console.warn('Teacher dashboard data query failed:', e.message);
  }

  let academicApprovals = null;
  let subjectProgress = [];
  if (user.role === 'senior_teacher') {
    try {
      academicApprovals = await getAcademicApprovalCounts();
    } catch (e) {
      console.warn('Senior Teacher approval counts failed:', e.message);
    }
    subjectProgress = await getSubjectProgress();
  }

  res.render('dashboard/teacher.njk', {
    title: 'Teacher Dashboard',
    timetable,
    attendanceToTake,
    marksToEnter,
    leaveRequests,
    academicApprovals,
    subjectProgress,
    currentDay: dayOfWeek
  });
}

// ---------------------------------------------------------------------------
// Director Dashboard Handler
// ---------------------------------------------------------------------------
async function renderDirectorDashboard(req, res, user) {
  let counts = { learners: 0, staff: 0, classes: 0 };
  let pendingLeave = [];
  let pendingFeedbackCount = 0;
  let pilotReport = null;
  const subjectProgress = await getSubjectProgress();

  try {
    const learnerCountRow = await queryOne(`SELECT COUNT(*) AS count FROM learners WHERE status = 'active'`);
    const staffCountRow = await queryOne(`SELECT COUNT(*) AS count FROM profiles WHERE role IN ('teacher','head_teacher','deputy','secretary','accountant') AND status = 'active'`);
    const classCountRow = await queryOne(`SELECT COUNT(*) AS count FROM classes`);

    counts.learners = parseInt(learnerCountRow?.count || 0, 10);
    counts.staff = parseInt(staffCountRow?.count || 0, 10);
    counts.classes = parseInt(classCountRow?.count || 0, 10);
  } catch (e) {
    console.warn('Counts query failed:', e.message);
  }

  try {
    pendingLeave = await queryAll(
      `SELECT lr.*, p.full_name AS staff_name, p.role AS staff_role
       FROM leave_requests lr
       JOIN profiles p ON p.id = lr.staff_id
       WHERE lr.status = 'pending'
       ORDER BY lr.created_at ASC
       LIMIT 10`
    );
  } catch (e) {
    console.warn('Pending leave query failed:', e.message);
  }

  try {
    const feedbackRow = await queryOne(
      `SELECT COUNT(*) AS count FROM feedback_submissions WHERE status = 'unread'`
    );
    pendingFeedbackCount = parseInt(feedbackRow?.count || 0, 10);
  } catch (e) {
    console.warn('Pending feedback query failed:', e.message);
  }

  try {
    pilotReport = await queryOne(
      `SELECT * FROM pilot_reports ORDER BY created_at DESC LIMIT 1`
    );
  } catch (e) {
    console.warn('Pilot report query failed:', e.message);
  }

  res.render('dashboard/director.njk', {
    title: 'Director Dashboard',
    counts,
    pendingLeave,
    pendingFeedbackCount,
    pilotReport,
    subjectProgress
  });
}

// ---------------------------------------------------------------------------
// Head Teacher Dashboard Handler
// ---------------------------------------------------------------------------
async function renderHeadTeacherDashboard(req, res, user) {
  let coverageSummary = { covered: 0, total: 0, percentage: 0 };
  let pendingLeave = [];
  let pendingCurriculumCount = 0;
  let activeExams = [];
  let reportClassId = null;
  let academicApprovals = null;

  try {
    const covRow = await queryOne(
      `SELECT COUNT(DISTINCT sub_strand_id) AS covered FROM coverage_entries`
    );
    const totalRow = await queryOne(
      `SELECT COUNT(*) AS total FROM curriculum_items WHERE item_type = 'sub_strand' AND approved_at IS NOT NULL AND superseded_at IS NULL`
    );
    const covered = parseInt(covRow?.covered || 0, 10);
    const total = parseInt(totalRow?.total || 0, 10);
    const percentage = total > 0 ? Math.round((covered / total) * 100) : 0;
    coverageSummary = { covered, total, percentage };
  } catch (e) {
    console.warn('Coverage summary query failed:', e.message);
  }

  try {
    pendingLeave = await queryAll(
      `SELECT lr.*, p.full_name AS staff_name, p.role AS staff_role
       FROM leave_requests lr
       JOIN profiles p ON p.id = lr.staff_id
       WHERE lr.status = 'pending'
       ORDER BY lr.created_at ASC
       LIMIT 10`
    );
  } catch (e) {
    console.warn('Head teacher pending leave failed:', e.message);
  }

  try {
    const currRow = await queryOne(
      `SELECT COUNT(*) AS count FROM curriculum_candidates WHERE status = 'pending'`
    );
    pendingCurriculumCount = parseInt(currRow?.count || 0, 10);
  } catch (e) {
    console.warn('Pending curriculum query failed:', e.message);
  }

  try {
    academicApprovals = await getAcademicApprovalCounts();
  } catch (e) {
    console.warn('Head Teacher approval counts failed:', e.message);
  }

  try {
    activeExams = await queryAll(
      `SELECT * FROM exams WHERE status = 'active' ORDER BY created_at DESC LIMIT 5`
    );
  } catch (e) {
    console.warn('Active exams query failed:', e.message);
  }

  try {
    const firstClass = await queryOne(`SELECT id FROM classes ORDER BY grade, name LIMIT 1`);
    reportClassId = firstClass?.id || null;
  } catch (e) {
    console.warn('Head teacher report class lookup failed:', e.message);
  }

  res.render('dashboard/head-teacher.njk', {
    title: 'Head Teacher Dashboard',
    coverageSummary,
    pendingLeave,
    pendingCurriculumCount,
    academicApprovals,
    activeExams,
    reportClassId
  });
}

// ---------------------------------------------------------------------------
// Generic Dashboard Handler (Secretary, Accountant, Deputy, Learner, Parent, Dev)
// ---------------------------------------------------------------------------
async function renderGenericDashboard(req, res, user) {
  const role = user.role;
  let stats = {};
  let quickLinks = [];
  let extraData = {};

  if (role === 'secretary') {
    quickLinks = [
      { title: 'Learner Admissions', desc: 'Process new and pending admissions', url: '/learners/admissions', icon: 'admissions' },
      { title: 'Learner Directory', desc: 'View and manage all enrolled learners', url: '/learners', icon: 'users' },
      { title: 'Fee Collection', desc: 'Record fee payments & print receipts', url: '/finance/payments', icon: 'finance' },
      { title: 'Attendance Registers', desc: 'Review daily class attendance', url: '/attendance', icon: 'clipboard' },
      { title: 'Leave Requests', desc: 'Submit and view leave applications', url: '/leave', icon: 'leave' }
    ];
    try {
      const activeLearners = await queryOne(`SELECT COUNT(*) AS count FROM learners WHERE status = 'active'`);
      const pendingAdmissions = await queryOne(`SELECT COUNT(*) AS count FROM admissions WHERE status = 'submitted'`);
      stats = {
        'Active Learners': activeLearners?.count || 0,
        'Pending Admissions': pendingAdmissions?.count || 0
      };

      const { getDailyRegisterStatus } = require('../lib/daily_register');
      const today = new Date().toISOString().split('T')[0];
      const fakeClock = req.query.fake_time || null;
      extraData.dailyRegister = await getDailyRegisterStatus(today, fakeClock);
    } catch (e) {
      console.warn('Secretary stats failed:', e.message);
    }

  } else if (role === 'accountant') {
    quickLinks = [
      { title: 'Fee Management', desc: 'Fee structures, balances & payments', url: '/finance', icon: 'fees' },
      { title: 'Record Payment', desc: 'Enter new payment & generate receipt', url: '/finance/payments/record', icon: 'plus' },
      { title: 'Staff Payroll', desc: 'Salaries, statutory deductions & payslips', url: '/payroll', icon: 'payroll' },
      { title: 'Financial Reports', desc: 'Fee collection & summary statements', url: '/finance/reports', icon: 'chart-bar' },
      { title: 'Leave Applications', desc: 'Submit personal leave request', url: '/leave', icon: 'leave' }
    ];
    try {
      const todayPayments = await queryOne(
        `SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE payment_date = CURRENT_DATE`
      );
      const totalPayments = await queryOne(
        `SELECT COALESCE(SUM(amount), 0) AS total FROM payments`
      );
      stats = {
        'Collected Today': 'KES ' + Number(todayPayments?.total || 0).toLocaleString(),
        'Total Collections': 'KES ' + Number(totalPayments?.total || 0).toLocaleString()
      };
    } catch (e) {
      console.warn('Accountant stats failed:', e.message);
    }

  } else if (role === 'deputy') {
    quickLinks = [
      { title: 'Exams & Assessment', desc: 'Manage exam sessions and mark entry', url: '/exams', icon: 'award' },
      { title: 'Attendance Dashboard', desc: 'School-wide attendance and absenteeism', url: '/attendance', icon: 'clipboard' },
      { title: 'Timetable', desc: 'Class schedules and teacher allocations', url: '/timetable', icon: 'clock' },
      { title: 'Curriculum & Schemes', desc: 'Review syllabus coverage & schemes', url: '/schemes', icon: 'curriculum' },
      { title: 'Academic Reports', desc: 'Class broadsheets & performance analysis', url: '/exams', icon: 'chart-line' }
    ];
    try {
      const activeExams = await queryOne(`SELECT COUNT(*) AS count FROM exams WHERE status = 'active'`);
      const classesCount = await queryOne(`SELECT COUNT(*) AS count FROM classes`);
      stats = {
        'Active Exams': activeExams?.count || 0,
        'Total Classes': classesCount?.count || 0
      };
      extraData.academicApprovals = await getAcademicApprovalCounts();
    } catch (e) {
      console.warn('Deputy stats failed:', e.message);
    }
    extraData.subjectProgress = await getSubjectProgress();

  } else if (role === 'learner') {
    quickLinks = [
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
        const results = await queryAll(
          `SELECT m.score, m.grade, s.name AS subject_name, e.name AS exam_name
           FROM marks m
           JOIN subjects s ON s.id = m.subject_id
           JOIN exams e ON e.id = m.exam_id
           WHERE m.learner_id = $1
           ORDER BY m.created_at DESC LIMIT 5`,
          [learner.id]
        );
        extraData.recentResults = results;

        stats = {
          'Admission No': learner.admission_no,
          'Class': learner.class_name || 'Unassigned'
        };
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
      { title: 'Complaints & Inquiries', desc: 'Submit and track concerns with school leadership', url: '/complaints', icon: 'complaints' },
      { title: 'Feedback', desc: 'Send suggestions or feedback to administration', url: '/feedback', icon: 'feedback' }
    ];

    try {
      const guardian = await queryOne(`SELECT id FROM guardians WHERE user_id = $1`, [user.id]);
      if (guardian) {
        const learners = await queryAll(
          `SELECT l.*, c.name AS class_name,
                  COALESCE((SELECT SUM(fs.amount) FROM fee_structures fs WHERE fs.class_id = l.class_id), 0) AS total_fee,
                  COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.learner_id = l.id), 0) AS total_paid
           FROM learners l
           JOIN learner_guardians lg ON lg.learner_id = l.id
           LEFT JOIN classes c ON c.id = l.class_id
           WHERE lg.guardian_id = $1`,
          [guardian.id]
        );
        extraData.learners = learners.map(l => ({
          ...l,
          balance: Math.max(0, Number(l.total_fee) - Number(l.total_paid))
        }));

        let unreadCount = 0;
        try {
          const unreadRes = await queryOne(
            `SELECT COUNT(r.id) AS unread
             FROM diary_recipients r
             WHERE r.guardian_id = $1 AND r.read_at IS NULL`,
            [guardian.id]
          );
          unreadCount = parseInt(unreadRes?.unread || 0, 10);
        } catch (_) {}

        stats = {
          'Linked Children': learners.length,
          'Diary Messages': unreadCount ? `${unreadCount} unread` : 'All read'
        };
      }
    } catch (e) {
      console.warn('Parent data failed:', e.message);
    }

  } else if (role === 'non_teaching_staff') {
    quickLinks = [
      { title: 'My Leave', desc: 'Apply for and review your leave requests', url: '/leave', icon: 'leave' }
    ];
    try {
      extraData.leaveRequests = await queryAll(
        `SELECT * FROM leave_requests WHERE staff_id = $1 ORDER BY created_at DESC LIMIT 5`,
        [user.id]
      );
    } catch (e) {
      console.warn('Non-teaching staff leave requests failed:', e.message);
    }
  } else {
    // Developer
    quickLinks = [
      { title: 'Developer Center', desc: 'Database migrations, seeds & debug logs', url: '/dev', icon: 'dev' },
      { title: 'Audit Log', desc: 'System-wide activity and security logs', url: '/audit', icon: 'audit' },
      { title: 'Pilot Feedback', desc: 'Track pilot issues and requirements', url: '/pilot', icon: 'feedback' },
      { title: 'All Staff', desc: 'Manage user profiles and roles', url: '/staff', icon: 'users' },
    ];
  }

  // Each role gets its own deliberate layout. generic.njk remains the safe
  // fallback for any role added without a dedicated dashboard.
  const templates = {
    deputy: 'dashboard/deputy.njk',
    secretary: 'dashboard/secretary.njk',
    accountant: 'dashboard/accountant.njk',
    learner: 'dashboard/learner.njk',
    parent: 'dashboard/parent.njk',
    developer: 'dashboard/developer.njk',
    non_teaching_staff: 'dashboard/non-teaching-staff.njk'
  };

  res.render(templates[role] || 'dashboard/generic.njk', {
    title: `${user.role.replace(/_/g, ' ').toUpperCase()} Dashboard`,
    role,
    stats,
    quickLinks,
    extraData,
    leaveRequests: extraData.leaveRequests || []
  });
}

module.exports = router;
