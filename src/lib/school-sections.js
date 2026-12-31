'use strict';

/**
 * Mary Royal School is organised into four sections. Each section owns its
 * classes, its own timetable shape and its own set of learning areas.
 */
const SECTIONS = {
  eye: {
    key: 'eye',
    label: 'EYE Section',
    grades: [0],
    classNames: ['PG', 'PP1', 'PP2'],
    learningAreas: [
      'Literacy', 'Numeracy', 'Creative Activities', 'Environmental Activities',
      'Religious Education', 'Physical Education', 'Play and Rest'
    ],
    periods: [
      { start: '08:30', end: '09:05', label: 'Lesson 1' },
      { start: '09:05', end: '09:40', label: 'Lesson 2' },
      { start: '09:40', end: '10:15', label: 'Lesson 3' },
      { start: '10:15', end: '10:45', label: 'Tea Break', isBreak: true },
      { start: '10:45', end: '11:20', label: 'Lesson 4' },
      { start: '11:20', end: '11:55', label: 'Lesson 5' },
      { start: '11:55', end: '12:30', label: 'Lesson 6' }
    ]
  },
  lower: {
    key: 'lower',
    label: 'Lower Classes',
    grades: [1, 2, 3],
    classNames: ['Grade 1', 'Grade 2', 'Grade 3'],
    learningAreas: [
      'English', 'Kiswahili', 'Mathematics', 'Environmental Activities',
      'Creative Activities', 'Religious Education', 'Physical Education'
    ],
    periods: [
      { start: '08:20', end: '08:55', label: 'Lesson 1' },
      { start: '08:55', end: '09:30', label: 'Lesson 2' },
      { start: '09:30', end: '09:50', label: 'Short Break', isBreak: true },
      { start: '09:50', end: '10:25', label: 'Lesson 3' },
      { start: '10:25', end: '11:00', label: 'Lesson 4' },
      { start: '11:00', end: '11:30', label: 'Short Break', isBreak: true },
      { start: '11:30', end: '12:05', label: 'Lesson 5' },
      { start: '12:05', end: '12:40', label: 'Lesson 6' },
      { start: '12:40', end: '14:00', label: 'Lunch Break', isBreak: true },
      { start: '14:00', end: '14:40', label: 'Lesson 7' },
      { start: '14:40', end: '15:10', label: 'Lesson 8' },
      { start: '15:10', end: '16:00', label: 'Games / Activities', isBreak: true }
    ]
  },
  upper: {
    key: 'upper',
    label: 'Upper Classes',
    grades: [4, 5, 6],
    classNames: ['Grade 4', 'Grade 5', 'Grade 6'],
    learningAreas: [
      'English', 'Kiswahili', 'Mathematics', 'Integrated Science', 'Social Studies',
      'Creative Arts', 'Religious Education', 'Agriculture and Nutrition', 'Physical Education'
    ],
    periods: [
      { start: '08:20', end: '08:55', label: 'Lesson 1' },
      { start: '08:55', end: '09:30', label: 'Lesson 2' },
      { start: '09:30', end: '09:50', label: 'Short Break', isBreak: true },
      { start: '09:50', end: '10:25', label: 'Lesson 3' },
      { start: '10:25', end: '11:00', label: 'Lesson 4' },
      { start: '11:00', end: '11:30', label: 'Tea Break', isBreak: true },
      { start: '11:30', end: '12:05', label: 'Lesson 5' },
      { start: '12:05', end: '12:40', label: 'Lesson 6' },
      { start: '12:40', end: '14:00', label: 'Lunch Break', isBreak: true },
      { start: '14:00', end: '14:40', label: 'Lesson 7' },
      { start: '14:40', end: '15:10', label: 'Lesson 8' },
      { start: '15:10', end: '16:00', label: 'Games / Activities', isBreak: true }
    ]
  },
  jss: {
    key: 'jss',
    label: 'Junior School (JSS)',
    grades: [7, 8, 9],
    classNames: ['Grade 7', 'Grade 8', 'Grade 9'],
    learningAreas: [
      'English', 'Kiswahili', 'Mathematics', 'Integrated Science', 'Social Studies',
      'Creative Arts', 'Religious Education', 'Agriculture and Nutrition',
      'Pre-Technical Studies', 'Computer Studies', 'Physical Education'
    ],
    periods: [
      { start: '08:00', end: '08:40', label: 'Lesson 1' },
      { start: '08:40', end: '09:20', label: 'Lesson 2' },
      { start: '09:20', end: '10:00', label: 'Lesson 3' },
      { start: '10:00', end: '10:30', label: 'Tea Break', isBreak: true },
      { start: '10:30', end: '11:10', label: 'Lesson 4' },
      { start: '11:10', end: '11:50', label: 'Lesson 5' },
      { start: '11:50', end: '12:30', label: 'Lesson 6' },
      { start: '12:30', end: '13:30', label: 'Lunch Break', isBreak: true },
      { start: '13:30', end: '14:10', label: 'Lesson 7' },
      { start: '14:10', end: '14:50', label: 'Lesson 8' },
      { start: '14:50', end: '15:30', label: 'Lesson 9' },
      { start: '15:30', end: '16:15', label: 'Games / Activities', isBreak: true }
    ]
  }
};

const SECTION_KEYS = Object.keys(SECTIONS);

function sectionForGrade(grade) {
  const number = Number(grade);
  for (const key of SECTION_KEYS) {
    if (SECTIONS[key].grades.includes(number)) return key;
  }
  return null;
}

function sectionOf(klass) {
  if (!klass) return null;
  if (SECTIONS[klass.section]) return klass.section;
  return sectionForGrade(klass.grade);
}

/** Curriculum design visibility follows school sections; Upper also includes JSS. */
function curriculumGradesForSection(section) {
  if (!SECTIONS[section]) return [];
  if (section === 'upper') return [...SECTIONS.upper.grades, ...SECTIONS.jss.grades];
  return [...SECTIONS[section].grades];
}

function sectionLabel(key) {
  return SECTIONS[key] ? SECTIONS[key].label : '';
}

function periodsForSection(key) {
  return (SECTIONS[key] || SECTIONS.upper).periods.map(period => ({ ...period }));
}

function teachingPeriodsForSection(key) {
  return periodsForSection(key).filter(period => !period.isBreak);
}

function classesForSection(classes, key) {
  if (!SECTIONS[key]) return classes || [];
  return (classes || []).filter(klass => sectionOf(klass) === key);
}

/**
 * Teachers see only their section's classes. A teacher without a section keeps
 * the legacy assignment-based scope until the Head Teacher assigns one.
 */
function visibleClassesFor(user, classes) {
  if (!user || !['teacher', 'senior_teacher'].includes(user.role)) return classes || [];
  if (user.section && SECTIONS[user.section]) return classesForSection(classes, user.section);
  return classes || [];
}

const ALL_LEARNING_AREAS = [...new Set(
  SECTION_KEYS.flatMap(key => SECTIONS[key].learningAreas)
)];

module.exports = {
  SECTIONS, SECTION_KEYS, ALL_LEARNING_AREAS,
  sectionForGrade, sectionOf, sectionLabel, curriculumGradesForSection,
  periodsForSection, teachingPeriodsForSection,
  classesForSection, visibleClassesFor
};
