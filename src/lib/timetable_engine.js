const { query, queryAll } = require('../db/connection');
const {
  SECTIONS, sectionForGrade, sectionOf, teachingPeriodsForSection
} = require('./school-sections');

// Standard teaching periods (Monday to Friday, 8 lessons daily)
const TEACHING_PERIODS = [
  { period: 1, start: '08:20', end: '08:55', label: 'Lesson 1' },
  { period: 2, start: '08:55', end: '09:30', label: 'Lesson 2' },
  { period: 3, start: '09:30', end: '10:05', label: 'Lesson 3' },
  // 10:05 - 10:25 Tea Break
  { period: 4, start: '10:25', end: '11:00', label: 'Lesson 4' },
  { period: 5, start: '11:00', end: '11:35', label: 'Lesson 5' },
  { period: 6, start: '11:35', end: '12:10', label: 'Lesson 6' },
  // 12:10 - 12:50 Lunch Break
  { period: 7, start: '12:50', end: '13:25', label: 'Lesson 7' },
  { period: 8, start: '13:25', end: '14:00', label: 'Lesson 8' }
];

const DAYS = [
  { id: 1, name: 'Monday' },
  { id: 2, name: 'Tuesday' },
  { id: 3, name: 'Wednesday' },
  { id: 4, name: 'Thursday' },
  { id: 5, name: 'Friday' }
];

function timeToMinutes(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || '').substring(0, 5));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/**
 * Validate a set of timetable slots against the 4 strict statutory rules
 * @param {Array} slots - Array of slot objects { class_id, subject_id, teacher_id, day_of_week, start_time, end_time, ... }
 * @param {Array} expectedAllocations - Optional array of { class_id, subject_id, periods_per_week }
 * @param {number} maxConsecutive - Maximum consecutive teaching lessons per teacher (default: 3)
 */
function validateTimetable(slots, expectedAllocations = [], maxConsecutive = 3) {
  const errors = [];
  const teacherSlots = new Map(); // key: `${teacher_id}-${day}` -> slots
  const classSlots = new Map();   // key: `${class_id}-${day}` -> slots
  const subjectCounts = new Map(); // key: `${class_id}-${subject_id}`
  const teacherDailyPeriods = new Map(); // key: `${teacher_id}-${day}` -> lesson time ranges

  slots.forEach(slot => {
    const day = Number(slot.day_of_week);
    const start = String(slot.start_time || '').substring(0, 5);
    const end = String(slot.end_time || '').substring(0, 5);
    const startMinutes = timeToMinutes(start);
    const endMinutes = timeToMinutes(end);
    if (!Number.isInteger(day) || day < 1 || day > 5
      || startMinutes === null || endMinutes === null || endMinutes <= startMinutes) {
      errors.push({
        type: 'invalid_time_range',
        message: `Timetable slot for ${slot.class_name || slot.class_id || 'class'} has an invalid day or time range.`
      });
      return;
    }

    // Rule 1: No teacher in two places at once
    if (slot.teacher_id) {
      const tKey = `${slot.teacher_id}-${day}`;
      const existing = teacherSlots.get(tKey) || [];
      if (existing.some(item => timeToMinutes(item.start_time) < endMinutes
        && timeToMinutes(item.end_time) > startMinutes)) {
        errors.push({
          type: 'teacher_double_booking',
          message: `Teacher clash: ${slot.teacher_name || 'Teacher'} is double-booked on Day ${day} from ${start} to ${end}.`
        });
      }
      existing.push(slot);
      teacherSlots.set(tKey, existing);
      const tdKey = `${slot.teacher_id}-${day}`;
      if (!teacherDailyPeriods.has(tdKey)) teacherDailyPeriods.set(tdKey, []);
      teacherDailyPeriods.get(tdKey).push({ startMinutes, endMinutes, teacherName: slot.teacher_name });
    }

    // Rule 2: No class with two subjects at once
    const cKey = `${slot.class_id}-${day}`;
    const existingClassSlots = classSlots.get(cKey) || [];
    if (existingClassSlots.some(item => timeToMinutes(item.start_time) < endMinutes
      && timeToMinutes(item.end_time) > startMinutes)) {
      errors.push({
        type: 'class_double_booking',
        message: `Class clash: Class ${slot.class_name || slot.class_id} has overlapping lessons on Day ${day} from ${start} to ${end}.`
      });
    }
    existingClassSlots.push(slot);
    classSlots.set(cKey, existingClassSlots);

    // Tally subject periods
    const subKey = `${slot.class_id}-${slot.subject_id}`;
    subjectCounts.set(subKey, (subjectCounts.get(subKey) || 0) + 1);
  });

  // Rule 3: Each subject gets its allocated periods
  if (expectedAllocations && expectedAllocations.length > 0) {
    expectedAllocations.forEach(alloc => {
      const key = `${alloc.class_id}-${alloc.subject_id}`;
      const scheduled = subjectCounts.get(key) || 0;
      const expected = alloc.periods_per_week || 5;
      if (scheduled !== expected) {
        errors.push({
          type: 'subject_allocation_mismatch',
          message: `Allocation clash: Subject ${alloc.subject_name || alloc.subject_id} for class ${alloc.class_name || alloc.class_id} has ${scheduled} scheduled periods, expected ${expected}.`
        });
      }
    });
  }

  // Rule 4: No more than maxConsecutive lessons for a teacher without break
  for (const [tdKey, lessons] of teacherDailyPeriods.entries()) {
    lessons.sort((a, b) => a.startMinutes - b.startMinutes);
    let consecutive = 1;
    for (let i = 1; i < lessons.length; i++) {
      if (lessons[i - 1].endMinutes === lessons[i].startMinutes) {
        consecutive++;
        if (consecutive > maxConsecutive) {
          const day = tdKey.substring(tdKey.lastIndexOf('-') + 1);
          errors.push({
            type: 'consecutive_lessons_exceeded',
            message: `Fatigue clash: ${lessons[i].teacherName || 'A teacher'} has ${consecutive} consecutive lessons on Day ${day} (maximum permitted is ${maxConsecutive}).`
          });
          break;
        }
      } else {
        consecutive = 1;
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Automatically draft a full weekly timetable across all classes
 */
async function generateDraftTimetable(options = {}) {
  const classes = await queryAll('SELECT id, name, grade, section FROM classes ORDER BY grade ASC, name ASC');
  const classSubjects = await queryAll(
    `SELECT cs.class_id, cs.subject_id, cs.teacher_id,
            s.name AS subject_name, s.code AS subject_code,
            c.name AS class_name,
            p.full_name AS teacher_name
     FROM class_subjects cs
     JOIN subjects s ON s.id = cs.subject_id
     JOIN classes c ON c.id = cs.class_id
     LEFT JOIN profiles p ON p.id = cs.teacher_id
     ORDER BY c.grade ASC, s.name ASC`
  );

  // Define period allocation per subject: 5 periods per week standard (1 per day)
  const expectedAllocations = classSubjects.map(cs => ({
    class_id: cs.class_id,
    subject_id: cs.subject_id,
    subject_name: cs.subject_name,
    class_name: cs.class_name,
    periods_per_week: 5
  }));

  // Attempt generator with retry on clash
  let draft = null;
  let validation = null;

  for (let attempt = 1; attempt <= 2; attempt++) {
    draft = [];
    const teacherGrid = new Map(); // teacher_id -> Set of `${day}-${period}`

    // Distribute 1 period per day for each subject of each class
    for (const c of classes) {
      const subjectsForClass = classSubjects.filter(cs => cs.class_id === c.id);
      
      // Each section has its own daily period count and times.
      const sectionPeriods = teachingPeriodsForSection(sectionOf(c));
      for (let day = 1; day <= 5; day++) {
        // Shuffle or rotate subjects for varied daily schedule
        const offset = (day + attempt) % subjectsForClass.length;
        const dailySubjects = [
          ...subjectsForClass.slice(offset),
          ...subjectsForClass.slice(0, offset)
        ];

        for (let pIdx = 0; pIdx < Math.min(dailySubjects.length, sectionPeriods.length); pIdx++) {
          const sub = dailySubjects[pIdx];
          const periodInfo = sectionPeriods[pIdx];
          const teacherId = sub.teacher_id;

          draft.push({
            class_id: c.id,
            class_name: c.name,
            subject_id: sub.subject_id,
            subject_name: sub.subject_name,
            teacher_id: teacherId,
            teacher_name: sub.teacher_name,
            day_of_week: day,
            start_time: `${periodInfo.start}:00`,
            end_time: `${periodInfo.end}:00`,
            period_number: pIdx + 1
          });
        }
      }
    }

    validation = validateTimetable(draft, expectedAllocations, 3);
    if (validation.valid) break;
  }

  return {
    valid: validation.valid,
    errors: validation.errors,
    slots: draft
  };
}

// ---------------------------------------------------------------------------
// Local smart generator (no external AI or web calls).
// ---------------------------------------------------------------------------

function firstDefined(...values) {
  return values.find(value => value !== undefined && value !== null && value !== '');
}

function normalizeSubject(raw, index) {
  let source = null;
  if (typeof raw === 'string') source = { id: raw, name: raw };
  else if (raw && typeof raw === 'object') source = raw;
  if (!source) return null;

  const id = firstDefined(source.id, source.subject_id, source.code,
    source.name, source.subject_name, `subject-${index + 1}`);
  const name = firstDefined(source.name, source.subject_name, source.title,
    source.label, source.id, source.subject_id, String(id));
  const teacherId = firstDefined(source.teacher_id, source.teacher, source.teacherId, null);
  const teacherName = firstDefined(source.teacher_name, source.teacherName, null);

  let requested = null;
  for (const key of ['periods_per_week', 'periodsPerWeek', 'weekly_periods',
    'weeklyPeriods', 'lessons_per_week', 'lessonsPerWeek']) {
    const value = Number(source[key]);
    if (Number.isFinite(value) && value > 0) {
      requested = Math.floor(value);
      break;
    }
  }

  return {
    id: String(id),
    name: String(name),
    teacher_id: teacherId ? String(teacherId) : null,
    teacher_name: teacherName ? String(teacherName) : null,
    requested
  };
}

/** Largest-remainder allocation so the weekly lesson target is exact. */
function allocateLessons(subjects, target) {
  if (!subjects.length) return [];
  const weights = subjects.map(subject => subject.requested || 0);
  const hasRequests = weights.some(weight => weight > 0);
  const effective = hasRequests ? weights : subjects.map(() => 1);
  const totalWeight = effective.reduce((sum, weight) => sum + weight, 0);
  if (totalWeight <= 0) return [];

  const exact = effective.map(weight => (target * weight) / totalWeight);
  const counts = exact.map(value => Math.floor(value));
  let remaining = target - counts.reduce((sum, count) => sum + count, 0);
  const order = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value), weight: effective[index] }))
    .sort((a, b) => b.fraction - a.fraction || b.weight - a.weight || a.index - b.index);
  for (let i = 0; remaining > 0 && order.length; i++, remaining--) {
    counts[order[i % order.length].index]++;
  }
  return counts;
}

function resolvePeriods(section, periods) {
  let source = Array.isArray(periods) && periods.length ? periods : null;
  if (!source) {
    source = teachingPeriodsForSection(section || 'upper');
  }
  const resolved = source
    .filter(period => period && !period.isBreak && !period.is_break && !/^break\b/i.test(String(period.label || '')))
    .map(period => ({
      start: String(firstDefined(period.start, period.start_time, '')).substring(0, 5),
      end: String(firstDefined(period.end, period.end_time, '')).substring(0, 5),
      label: period.label || ''
    }))
    .filter(period => /^\d{2}:\d{2}$/.test(period.start) && /^\d{2}:\d{2}$/.test(period.end));
  return resolved.length ? resolved : TEACHING_PERIODS.map(period => ({ ...period }));
}

/**
 * Build a clash-free weekly grid by rotating subjects across the five days and
 * using only the teaching periods of the given section. Pure and local: it
 * performs no database or network calls.
 *
 * @param {Object} options
 * @param {string|Object} options.section - section key ('eye', 'lower', 'upper', 'jss') or class row
 * @param {number} options.lessonsPerWeek - total lessons to place (defaults to a full week)
 * @param {Array} options.subjects - subject rows/strings, optionally with periods_per_week and teacher_id
 * @param {Array} options.periods - optional period rows (breaks are ignored)
 * @returns {{valid: boolean, errors: Array, slots: Array, allocations: Array}}
 */
function generateSmartTimetable(options = {}) {
  const sectionValue = options.section;
  const section = sectionValue && typeof sectionValue === 'object'
    ? sectionOf(sectionValue)
    : (SECTIONS[sectionValue] ? sectionValue : sectionForGrade(sectionValue));

  const subjects = (Array.isArray(options.subjects) ? options.subjects : [])
    .map(normalizeSubject)
    .filter(Boolean);

  const teachingPeriods = resolvePeriods(section, options.periods);
  const capacity = teachingPeriods.length * DAYS.length;
  const requestedLessons = Number(firstDefined(options.lessonsPerWeek, options.lessons_per_week, NaN));
  const subjectTotal = subjects.reduce((sum, subject) => sum + (subject.requested || 0), 0);
  let target = Number.isFinite(requestedLessons) && requestedLessons > 0
    ? Math.floor(requestedLessons)
    : (subjectTotal > 0 ? subjectTotal : capacity);
  target = Math.max(0, Math.min(target, capacity));

  const classId = options.classId || options.class_id || 'class';
  const className = options.className || options.class_name || null;
  const allocations = allocateLessons(subjects, target);
  const expectedAllocations = subjects.map((subject, index) => ({
    class_id: classId,
    subject_id: subject.id,
    subject_name: subject.name,
    periods_per_week: allocations[index] || 0
  }));

  const emptyResult = {
    valid: false,
    errors: [{ type: 'no_subjects', message: 'At least one subject is required to build a timetable.' }],
    slots: [],
    allocations: expectedAllocations,
    section,
    periodsPerDay: teachingPeriods.length,
    lessonsPerWeek: target
  };
  if (!subjects.length || !target) {
    if (!subjects.length) return emptyResult;
    emptyResult.errors = [{ type: 'no_capacity', message: 'This section has no teaching periods available.' }];
    return emptyResult;
  }

  const maxConsecutive = Number(options.maxConsecutive) || 3;
  const base = Math.floor(target / DAYS.length);
  const extra = target % DAYS.length;

  function buildCandidate(rotationStep, bias) {
    const remaining = allocations.slice();
    const slots = [];

    for (let dayIndex = 0; dayIndex < DAYS.length; dayIndex++) {
      const left = remaining.reduce((sum, count) => sum + count, 0);
      if (!left) break;
      const quota = Math.min(teachingPeriods.length, left, base + (dayIndex < extra ? 1 : 0));
      const usedToday = new Set();
      const order = subjects.map((_, index) =>
        (dayIndex * rotationStep + bias + index) % subjects.length);

      for (let periodIndex = 0; periodIndex < quota; periodIndex++) {
        let chosen = order.find(index => remaining[index] > 0 && !usedToday.has(index));
        if (chosen === undefined) chosen = order.find(index => remaining[index] > 0);
        if (chosen === undefined) break;

        remaining[chosen]--;
        usedToday.add(chosen);
        const period = teachingPeriods[periodIndex];
        const subject = subjects[chosen];
        const slot = {
          subject_id: subject.id,
          subject_name: subject.name,
          teacher_id: subject.teacher_id,
          teacher_name: subject.teacher_name,
          day_of_week: DAYS[dayIndex].id,
          start_time: `${period.start}:00`,
          end_time: `${period.end}:00`,
          period_number: periodIndex + 1
        };
        slot.class_id = classId;
        if (className) slot.class_name = className;
        slots.push(slot);
      }
    }
    return slots;
  }

  // Different rotations avoid piling one teacher's subjects into four or more
  // consecutive periods. Keep the first candidate that passes the rule engine.
  let best = null;
  const rotations = Math.min(subjects.length, 7);
  for (let bias = 0; bias < Math.min(subjects.length, 3); bias++) {
    for (let step = 1; step <= rotations; step++) {
      const candidate = buildCandidate(step, bias);
      const validation = validateTimetable(candidate, expectedAllocations, maxConsecutive);
      if (!best || validation.errors.length < best.errors.length) {
        best = { ...validation, slots: candidate };
      }
      if (validation.valid) {
        best = { ...validation, slots: candidate };
        break;
      }
    }
    if (best && best.valid) break;
  }

  const grid = {};
  for (const day of DAYS) grid[day.id] = {};
  for (const slot of best.slots) {
    grid[slot.day_of_week][String(slot.start_time).substring(0, 5)] = slot;
  }

  return {
    valid: best.valid,
    errors: best.errors,
    slots: best.slots,
    allocations: expectedAllocations,
    section,
    periodsPerDay: teachingPeriods.length,
    lessonsPerWeek: target,
    grid
  };
}

module.exports = {
  TEACHING_PERIODS,
  DAYS,
  timeToMinutes,
  validateTimetable,
  generateDraftTimetable,
  generateSmartTimetable
};
