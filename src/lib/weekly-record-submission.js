'use strict';

const { authQuery, authQueryOne } = require('../db/connection');
const { notifyRoles } = require('./notifications');
const { sameSubject } = require('./subject-aliases');

const RECIPIENT_ROLES = ['deputy', 'senior_teacher', 'head_teacher', 'director'];

function datePlusDays(dateText, days) {
  const date = new Date(`${dateText}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function runWeeklyRecordSubmissions() {
  const calendar = await authQueryOne(
    `SELECT (date_trunc('week', NOW() AT TIME ZONE 'Africa/Nairobi'))::date::text AS week_start`
  );
  if (!calendar?.week_start) throw new Error('Could not determine the Nairobi school week.');
  const weekStart = calendar.week_start;
  const weekEnd = datePlusDays(weekStart, 4);

  const [deliveries, assignments] = await Promise.all([
    authQuery(
      `SELECT completion.user_id AS teacher_id, profile.full_name AS teacher_name,
              completion.scheme_id, completion.lesson_id, completion.delivery_status,
              completion.taught_on, completion.rescheduled_to, completion.actual_work,
              completion.reflection, completion.remarks, completion.updated_at,
              lesson.term, lesson.year, lesson.week, lesson.lesson_no, lesson.lesson_type,
              lesson.strand, lesson.sub_strand, lesson.outcomes,
              scheme.grade, scheme.subject AS scheme_subject
       FROM curriculum_lesson_completions completion
       JOIN curriculum_lessons lesson
         ON lesson.scheme_id = completion.scheme_id AND lesson.lesson_id = completion.lesson_id
       JOIN curriculum_schemes scheme ON scheme.id = completion.scheme_id
       JOIN profiles profile ON profile.id = completion.user_id
       WHERE completion.updated_at >= ($1::date::timestamp AT TIME ZONE 'Africa/Nairobi')
         AND completion.updated_at < (($2::date + 1)::timestamp AT TIME ZONE 'Africa/Nairobi')
         AND scheme.status IN ('active', 'archived')
       ORDER BY completion.user_id, lesson.term, lesson.week, lesson.lesson_no`,
      [weekStart, weekEnd]
    ),
    authQuery(
      `SELECT assignment.teacher_id, assignment.class_id, assignment.subject_id,
              class.name AS class_name, class.grade, subject.name AS subject_name
       FROM class_subjects assignment
       JOIN classes class ON class.id = assignment.class_id
       JOIN subjects subject ON subject.id = assignment.subject_id
       WHERE assignment.teacher_id IS NOT NULL`
    )
  ]);

  const grouped = new Map();
  for (const delivery of deliveries.rows) {
    const matchingAssignments = assignments.rows.filter(assignment =>
      assignment.teacher_id === delivery.teacher_id
      && Number(assignment.grade) === Number(delivery.grade)
      && sameSubject(delivery.scheme_subject, assignment.subject_name)
    );
    for (const assignment of matchingAssignments) {
      const key = `${delivery.teacher_id}|${assignment.class_id}|${assignment.subject_id}|${delivery.year}|${delivery.term}`;
      if (!grouped.has(key)) {
        grouped.set(key, {
          teacher_id: delivery.teacher_id,
          teacher_name: delivery.teacher_name,
          class_id: assignment.class_id,
          class_name: assignment.class_name,
          subject_id: assignment.subject_id,
          subject_name: assignment.subject_name,
          school_year: Number(delivery.year),
          term: Number(delivery.term),
          entries: []
        });
      }
      grouped.get(key).entries.push({
        lesson_id: delivery.lesson_id,
        week: Number(delivery.week),
        lesson_no: Number(delivery.lesson_no),
        lesson_type: delivery.lesson_type,
        strand: delivery.strand,
        sub_strand: delivery.sub_strand,
        outcomes: delivery.outcomes,
        delivery_status: delivery.delivery_status,
        taught_on: delivery.taught_on,
        rescheduled_to: delivery.rescheduled_to,
        actual_work: delivery.actual_work,
        reflection: delivery.reflection,
        remarks: delivery.remarks,
        updated_at: delivery.updated_at
      });
    }
  }

  let submitted = 0;
  for (const report of grouped.values()) {
    const result = await authQuery(
      `INSERT INTO record_of_work_submissions
         (teacher_id, class_id, subject_id, week_start, week_end, school_year, term,
          teacher_name, class_name, subject_name, entries)
       VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8, $9, $10, $11::jsonb)
       ON CONFLICT (teacher_id, class_id, subject_id, week_start) DO NOTHING
       RETURNING id`,
      [report.teacher_id, report.class_id, report.subject_id, weekStart, weekEnd,
        report.school_year, report.term, report.teacher_name, report.class_name,
        report.subject_name, JSON.stringify(report.entries)]
    );
    const submissionId = result.rows[0]?.id;
    if (!submissionId) continue;
    submitted += 1;
    const message = `Weekly Record of Work submitted: ${report.teacher_name}, ${report.class_name}, ${report.subject_name} (week ending ${weekEnd}).`;
    await notifyRoles(RECIPIENT_ROLES, 'lesson-plans',
      `${message} /lesson-plans/records/submissions/${submissionId}`);
  }

  return { weekStart, weekEnd, submitted };
}

module.exports = { runWeeklyRecordSubmissions, RECIPIENT_ROLES };
