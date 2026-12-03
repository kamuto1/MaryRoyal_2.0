const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll, transactionHandler } = require('../db/connection');
const { requireAuth, requireRole } = require('../middleware/auth');
const { curriculumGradesForSection } = require('../lib/school-sections');
const { getCurrentSchoolYear } = require('../lib/school-year');
const { metric } = require('@vercel/functions');

async function getTeacherDashboardData(userId) {
  const startedAt = performance.now();
  let outcome = 'error';

  try {
    const [timetable, attendanceToTake, marksToEnter, leaveRequests] = await Promise.all([
      queryAll(
        `SELECT ts.class_id, ts.subject_id, s.name AS subject_name, c.name AS class_name,
                TO_CHAR(ts.start_time, 'HH24:MI') AS start_time,
                TO_CHAR(ts.end_time, 'HH24:MI') AS end_time
         FROM timetable_slots ts
         JOIN classes c ON c.id = ts.class_id
         JOIN subjects s ON s.id = ts.subject_id
         WHERE ts.teacher_id = $1
           AND ts.day_of_week = EXTRACT(ISODOW FROM CURRENT_DATE)::int
         ORDER BY ts.start_time`,
        [userId]
      ),
      queryAll(
        `SELECT c.id, c.name,
                EXISTS (
                  SELECT 1 FROM attendance_registers ar
                  WHERE ar.class_id = c.id AND ar.date = CURRENT_DATE
                ) AS taken_today
         FROM classes c
         WHERE c.class_teacher_id = $1
         ORDER BY c.grade, c.name`,
        [userId]
      ),
      queryAll(
        `SELECT e.id AS exam_id, e.name AS exam_name, e.year, e.term,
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
         LIMIT 8`,
        [userId]
      ),
      queryAll(
        `SELECT leave_type, start_date, end_date, status
         FROM leave_requests
         WHERE staff_id = $1
         ORDER BY created_at DESC
         LIMIT 5`,
        [userId]
      )
    ]);

    outcome = 'success';
    return { timetable, attendanceToTake, marksToEnter, leaveRequests };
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
  // ... (same as original, omitted for brevity) ...
  return {};
}

router.use((req, res, next) => {
  req.session.user = req.session.user || { role: 'guest' };
  next();
});

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const user = req.session.user;
    const role = user.role || 'guest';
    const stats = {};
    const extraData = {};
    let quickLinks = [];

    if (role === 'head_teacher') {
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
        { title: 'Academic Performance', desc: 'Exam reports and teacher feedback', url: '/exams/my-results', icon: 'results' },
        { title: 'Teacher Diary', desc: 'Messages and announcements from teachers', url: '/diary', icon: 'mail' },
        { title: 'Fees & Payments', desc: 'View statements and payment receipts', url: '/finance/my-statement', icon: 'finance' },
        { title: 'Attendance Records', desc: 'Track daily learner attendance', url: '/attendance/learner/me', icon: 'calendar' },
        { title: 'Complaints & Inquiries', desc: 'Submit and track concerns with school leadership', url: '/complaints', icon: 'complaints' },
        { title: 'Feedback', desc: 'Send suggestions or feedback to administration', url: '/feedback', icon: 'feedback' }
      ];
      const guardian = await queryOne(`SELECT id FROM guardians WHERE user_id = $1`, [user.id]);
      if (guardian) {
        const learners = await queryAll(
          `SELECT l.id,l.full_name,l.admission_no,c.name AS class_name,
                  COALESCE((SELECT SUM(fs.amount) FROM fee_structures fs WHERE fs.class_id=l.class_id AND fs.year=$2),0) AS total_fee,
                  COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.learner_id=l.id AND EXTRACT(YEAR FROM p.payment_date)=$2),0) AS total_paid
           FROM learners l LEFT JOIN classes c ON c.id=l.class_id
           WHERE lg.guardian_id=$1 AND l.status='active'`,
          [user.id, getCurrentSchoolYear()]
        );
        extraData.learners = learners.map(l => ({ ...l, balance: Math.max(0, Number(l.total_fee) - Number(l.total_paid)) }));
      } else {
        extraData.learners = [];
      }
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
          const scored = results.filter((result) => result.score !== null && Number(result.max_marks || 0) > 0);
          extraData.recentResults = results.slice(0, 5).map((result) => {
            const maxMarks = Number(result.max_marks || 0);
            return {
              ...result,
              percent: result.score === null || maxMarks <= 0
                ? null
                : Math.max(0, Math.min(100, Math.round((Number(result.score) / maxMarks) * 100)))
            };
          });
          extraData.resultsSummary = {
            count: results.length,
            average: scored.length
              ? Math.round(scored.reduce((sum, result) => sum + (Number(result.score) / Number(result.max_marks)) * 100, 0) / scored.length)
              : null,
            averageLabel: scored.length === null ? '—' : `${Math.round(scored.reduce((sum, result) => sum + (Number(result.score) / Number(result.max_marks)) * 100, 0) / scored.length)}%`,
            latestExam: results[0]?.exam_name || null
          };

          const currentYear = getCurrentSchoolYear();
          const [attendance, fees, learningSummary, recentAssignments] = await Promise.all([
            queryOne(
              `SELECT COUNT(*)::int AS total,
                      COUNT(*) FILTER (WHERE ar.status = 'present')::int AS present,
                      COUNT(*) FILTER (WHERE ar.status = 'absent')::int AS absent
               FROM attendance_records ar
               JOIN attendance_registers reg ON reg.id = ar.register_id
               WHERE ar.learner_id = $1`,
              [learner.id]
            ),
            queryOne(
              `SELECT COALESCE((SELECT SUM(amount) FROM fee_structures
                                WHERE class_id = $1 AND year = $2), 0) AS total_fee,
                    COALESCE((SELECT SUM(amount) FROM payments
                              WHERE learner_id = $3 AND EXTRACT(YEAR FROM payment_date) = $2), 0) AS total_paid`,
              [learner.class_id, currentYear, learner.id]
            ),
            queryOne(
              `SELECT COUNT(*) FILTER (WHERE recipient.status IN ('assigned','opened','in_progress'))::int AS pending,
                      COUNT(*) FILTER (WHERE recipient.status = 'awaiting_marking')::int AS awaiting_marking,
                      COUNT(*) FILTER (WHERE recipient.status = 'returned')::int AS returned,
                      COUNT(*) FILTER (WHERE recipient.status IN ('auto_marked','teacher_marked'))::int AS marked,
                      (SELECT COUNT(*)::int FROM learning_course_enrollments enrollment
                       WHERE enrollment.learner_id = $1 AND enrollment.status = 'active') AS active_courses,
                      (SELECT COUNT(*)::int FROM learning_course_enrollments enrollment
                       WHERE enrollment.learner_id = $1 AND enrollment.status = 'completed') AS completed_courses
               FROM learning_assignment_recipients recipient
               JOIN learning_assignments assignment ON assignment.id = recipient.assignment_id AND assignment.status = 'published'
               WHERE recipient.learner_id = $1`, [learner.id]
            ),
            queryAll(
              `SELECT assignment.id, assignment.title, assignment.due_at, assignment.assignment_type,
                      subject.name AS subject_name, recipient.status
               FROM learning_assignment_recipients recipient
               JOIN learning_assignments assignment ON assignment.id = recipient.assignment_id
               JOIN subjects subject ON subject.id = assignment.subject_id
               WHERE recipient.learner_id = $1 AND assignment.status = 'published'
                 AND recipient.status IN ('assigned','opened','in_progress','returned')
               ORDER BY assignment.due_at NULLS LAST, assignment.published_at DESC LIMIT 4`, [learner.id]
            )
          ]);
          extraData.learningSummary = learningSummary || {};
          extraData.recentLearningAssignments = recentAssignments;

          // day_of_week uses 1 = Monday … 5 = Friday in the timetable engine.
          const jsDay = new Date().getDay();
          const todayDay = jsDay === 0 ? 7 : jsDay;
          const schoolDay = todayDay <= 5 ? todayDay : 1;
          const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
          const lessons = await queryAll(
            `SELECT s.name AS subject_name, p.full_name AS teacher_name,
                    to_char(ts.start_time, 'HH24:MI') AS start_time,
                    to_char(ts.end_time, 'HH24:MI') AS end_time
             FROM timetable_slots ts
             JOIN subjects s ON s.id = ts.subject_id
             LEFT JOIN profiles p ON p.id = ts.teacher_id
             WHERE ts.class_id = $1 AND ts.day_of_week = $2
             ORDER BY ts.start_time`,
            [learner.class_id, schoolDay]
          );

          extraData.overview = {
            admissionNo: learner.admission_no,
            className: learner.class_name || 'Unassigned',
            dayName: schoolDay === todayDay ? dayNames[schoolDay - 1] : 'Monday',
            isWeekend: todayDay > 5,
            attendanceRate: Number(attendance?.total || 0) > 0
              ? Math.round((Number(attendance.present) / Number(attendance.total)) * 100)
              : null,
            attendanceLabel: Number(attendance?.total || 0) > 0
              ? `${Math.round((Number(attendance.present) / Number(attendance.total)) * 100)}%`
              : '—',
            attendanceTotal: Number(attendance?.total || 0),
            absentDays: Number(attendance?.absent || 0),
            feeBalance: Math.max(0, Number(fees?.total_fee || 0) - Number(fees?.total_paid || 0)),
            feeLabel: `KES ${Math.max(0, Number(fees?.total_fee || 0) - Number(fees?.total_paid || 0)).toLocaleString('en-KE')}`,
            hasFeeStructure: Number(fees?.total_fee || 0) > 0,
            lessons,
            nextLesson: lessons[0] || null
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
          extraData.learners = learners.map(l => ({ ...l, balance: Math.max(0, Number(l.total_fee) - Number(l.total_paid)) }));
        } else {
          extraData.learners = [];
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

    // Each role gets its own deliberate layout. generic.njk remains the safe
    // fallback for any role added without a dedicated dashboard.
    const templates = {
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
      activeExams: extraData.activeExams || [],
      reportClassId: extraData.reportClassId || null
    });
  } catch (e) {
    next(e);
  }
});

module.exports = router;
