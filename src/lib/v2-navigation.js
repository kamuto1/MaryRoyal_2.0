'use strict';
/**
 * Navigation model for the rebuilt frontend (v2).
 * Mirrors the destinations and role rules of src/views/partials/nav.njk and
 * tabs.njk exactly — no new destinations are invented and none are dropped.
 * Pure function, no I/O. Exposed to Nunjucks as `v2nav(...)`.
 */

const TAB_LABELS = {
  '/learning': 'Learning',
  '/attendance': 'Attendance',
  '/curriculum/dashboard': 'Coverage',
  '/exams': 'Exams',
  '/lesson-plans/records': 'Records',
  '/finance': 'Finance',
  '/finance/payments': 'Payments',
  '/exams/my-results': 'Results',
  '/finance/my-statement': 'Fees',
  '/welfare/member': 'Welfare',
  '/complaints': 'Support',
  '/leave': 'Leave',
  '/curriculum': 'Curriculum',
  '/audit': 'Audit',
};

const PRIVACY = { href: '/privacy', icon: 'shield', label: 'Privacy notice', section: 'privacy' };

function roleGroups(role, user, userPrivileges) {
  const has = p => Array.isArray(userPrivileges) && userPrivileges.includes(p);
  const hasSection = user && user.section != null;

  if (role === 'teacher' || role === 'senior_teacher') {
    return [
      { label: 'Overview', items: [{ href: '/dashboard', icon: 'home', label: 'Today' }] },
      { label: 'Teaching', items: [
        { href: '/learning', icon: 'book', label: 'E-learning' },
        { href: '/curriculum/assistant', icon: 'search', label: 'Curriculum assistant' },
        { href: '/schemes', icon: 'schemes', label: 'Schemes of work' },
        { href: '/classes', icon: 'classes', label: 'Classes', when: hasSection },
        { href: '/attendance', icon: 'attendance', label: 'Attendance' },
        { href: '/curriculum', icon: 'curriculum', label: 'KICD designs' },
        { href: '/lesson-plans', icon: 'lesson-plans', label: 'Lesson plans' },
        { href: '/lesson-plans/records', icon: 'records', label: 'Records of work' },
        { href: '/lesson-plans/records/submissions', icon: 'records', label: 'Weekly records', when: role === 'senior_teacher' },
        { href: '/learners/admissions', icon: 'admissions', label: 'Admissions', when: role === 'senior_teacher' },
        { href: '/library', icon: 'book', label: 'Library' },
      ] },
      { label: 'Assessment', items: [{ href: '/exams', icon: 'exams', label: 'Examinations' }] },
      { label: 'Personal', items: [
        { href: '/complaints', icon: 'complaints', label: 'Complaints & inquiries' },
        { href: '/leave', icon: 'leave', label: 'Leave' },
      ] },
      { label: 'More', items: [
        { href: '/welfare/member', icon: 'wallet', label: 'Staff welfare' },
        { href: '/welfare/record', icon: 'money', label: 'Record welfare', when: has('record_welfare') },
        { href: '/support', icon: 'help', label: 'Developer support', section: 'support' },
        { href: '/diary', icon: 'chat', label: 'Parent diary' },
      ] },
    ];
  }
  if (role === 'non_teaching_staff') {
    return [
      { label: 'Overview', items: [{ href: '/dashboard', icon: 'home', label: 'Today' }] },
      { label: 'Personal', items: [
        { href: '/leave', icon: 'leave', label: 'Leave requests' },
        { href: '/complaints', icon: 'complaints', label: 'Complaints & inquiries' },
      ] },
      { label: 'More', items: [
        { href: '/welfare/member', icon: 'wallet', label: 'Staff welfare' },
        { href: '/support', icon: 'help', label: 'Developer support', section: 'support' },
      ] },
    ];
  }
  if (role === 'head_teacher') {
    return [
      { label: 'Overview', items: [
        { href: '/dashboard', icon: 'home', label: 'School overview' },
        { href: '/curriculum/dashboard', icon: 'chart-line', label: 'Coverage dashboard' },
      ] },
      { label: 'Curriculum', items: [
        { href: '/curriculum', icon: 'curriculum', label: 'Curriculum designs' },
        { href: '/academic-calendar', icon: 'calendar-check', label: 'Term dates & progression' },
      ] },
      { label: 'Teaching & learning', items: [
        { href: '/learning', icon: 'book', label: 'E-learning' },
        { href: '/curriculum/assistant', icon: 'search', label: 'Curriculum assistant' },
        { href: '/schemes', icon: 'schemes', label: 'Schemes of work' },
        { href: '/lesson-plans', icon: 'lesson-plans', label: 'Lesson plans' },
        { href: '/attendance', icon: 'attendance', label: 'Attendance' },
        { href: '/timetable', icon: 'timetable', label: 'Timetables' },
        { href: '/complaints', icon: 'complaints', label: 'Complaints & inquiries' },
      ] },
      { label: 'Assessment', items: [{ href: '/exams', icon: 'exams', label: 'Examinations' }] },
      { label: 'People', items: [
        { href: '/learners', icon: 'learners', label: 'Learners' },
        { href: '/learners/admissions', icon: 'admissions', label: 'Admissions' },
        { href: '/staff', icon: 'staff', label: 'Staff' },
        { href: '/classes', icon: 'classes', label: 'Classes' },
        { href: '/accounts/new-parent', icon: 'parent', label: 'Parent accounts' },
        { href: '/messages', icon: 'chat', label: 'Private message inbox' },
      ] },
      { label: 'More', items: [
        { href: '/welfare/member', icon: 'wallet', label: 'My welfare' },
        { href: '/pilot', icon: 'feedback', label: 'Pilot feedback & report' },
        { href: '/support', icon: 'help', label: 'Developer support', section: 'support' },
        { href: '/diary', icon: 'chat', label: 'Parent diary' },
      ] },
    ];
  }
  if (role === 'deputy') {
    return [
      { label: 'Overview', items: [
        { href: '/dashboard', icon: 'home', label: 'School overview' },
        { href: '/curriculum/dashboard', icon: 'chart-line', label: 'Coverage dashboard' },
      ] },
      { label: 'Assessment', items: [{ href: '/exams', icon: 'exams', label: 'Examinations' }] },
      { label: 'Curriculum', items: [
        { href: '/learning', icon: 'book', label: 'E-learning' },
        { href: '/curriculum/assistant', icon: 'search', label: 'Curriculum assistant' },
        { href: '/schemes', icon: 'schemes', label: 'Schemes of work' },
        { href: '/curriculum', icon: 'curriculum', label: 'Curriculum designs' },
        { href: '/lesson-plans/records', icon: 'records', label: 'Records of work' },
        { href: '/lesson-plans/records/submissions', icon: 'records', label: 'Weekly records' },
        { href: '/academic-calendar', icon: 'calendar-check', label: 'Term dates & progression' },
      ] },
      { label: 'Operations', items: [
        { href: '/learners/admissions', icon: 'admissions', label: 'Admissions' },
        { href: '/attendance/dashboard', icon: 'attendance', label: 'Attendance' },
        { href: '/timetable', icon: 'timetable', label: 'Timetables' },
        { href: '/library', icon: 'book', label: 'Library' },
      ] },
      { label: 'More', items: [
        { href: '/welfare/member', icon: 'wallet', label: 'My welfare' },
        { href: '/support', icon: 'help', label: 'Developer support', section: 'support' },
        { href: '/diary', icon: 'chat', label: 'Parent diary' },
      ] },
    ];
  }
  if (role === 'director') {
    return [
      { label: 'Overview', items: [
        { href: '/dashboard', icon: 'home', label: 'School overview' },
        { href: '/curriculum/dashboard', icon: 'chart-line', label: 'Academic progress' },
      ] },
      { label: 'People', items: [
        { href: '/staff', icon: 'staff', label: 'Staff' },
        { href: '/learners', icon: 'learners', label: 'Learners' },
        { href: '/learners/parents', icon: 'parent', label: 'Parent accounts & guardians' },
        { href: '/classes', icon: 'classes', label: 'Classes' },
        { href: '/learners/admissions', icon: 'admissions', label: 'Admissions' },
      ] },
      { label: 'Academics', items: [
        { href: '/learning', icon: 'book', label: 'E-learning' },
        { href: '/curriculum/assistant', icon: 'search', label: 'Curriculum assistant' },
        { href: '/schemes', icon: 'schemes', label: 'Schemes of work' },
        { href: '/schemes/documents/upload', icon: 'upload', label: 'Upload scheme PDF' },
        { href: '/exams', icon: 'exams', label: 'Examinations' },
        { href: '/curriculum', icon: 'curriculum', label: 'Curriculum designs' },
        { href: '/lesson-plans', icon: 'records', label: 'Lesson plans' },
        { href: '/lesson-plans/records/submissions', icon: 'records', label: 'Weekly records' },
        { href: '/attendance', icon: 'attendance', label: 'Attendance' },
        { href: '/academic-calendar', icon: 'calendar-check', label: 'Term dates & progression' },
      ] },
      { label: 'School operations', items: [
        { href: '/leave', icon: 'leave', label: 'Staff leave' },
        { href: '/complaints', icon: 'complaints', label: 'Complaints & inquiries' },
        { href: '/messages', icon: 'chat', label: 'Messages' },
        { href: '/timetable', icon: 'timetable', label: 'Timetables' },
        { href: '/library', icon: 'book', label: 'Library' },
      ] },
      { label: 'Institution', items: [
        { href: '/finance', icon: 'finance', label: 'Finance' },
        { href: '/finance/reports', icon: 'results', label: 'Financial statements' },
        { href: '/payroll', icon: 'finance', label: 'Payroll' },
        { href: '/audit', icon: 'audit', label: 'Audit trail' },
      ] },
      { label: 'More', items: [
        { href: '/welfare', icon: 'wallet', label: 'Welfare scheme' },
        { href: '/pilot', icon: 'feedback', label: 'Pilot feedback & report' },
        { href: '/support', icon: 'help', label: 'Developer support', section: 'support' },
        { href: '/diary', icon: 'chat', label: 'Parent diary' },
      ] },
    ];
  }
  if (role === 'secretary') {
    return [
      { label: 'Overview', items: [{ href: '/dashboard', icon: 'home', label: 'Front office' }] },
      { label: 'Learners', items: [
        { href: '/learners', icon: 'learners', label: 'Learner registry' },
        { href: '/learners/admissions', icon: 'admissions', label: 'Admissions' },
        { href: '/classes', icon: 'classes', label: 'Classes' },
        { href: '/attendance', icon: 'attendance', label: 'Attendance' },
      ] },
      { label: 'Finance', items: [
        { href: '/finance', icon: 'fees', label: 'Fees' },
        { href: '/finance/payments', icon: 'receipt', label: 'Payments' },
        { href: '/finance/balances', icon: 'wallet', label: 'Balances' },
      ] },
      { label: 'Reports', items: [{ href: '/exams', icon: 'results', label: 'Term report cards' }] },
      { label: 'Directory', items: [
        { href: '/staff', icon: 'staff', label: 'Staff' },
        { href: '/accounts/new-parent', icon: 'parent', label: 'Parent accounts' },
        { href: '/timetable', icon: 'timetable', label: 'Timetables' },
        { href: '/complaints', icon: 'complaints', label: 'Complaints & inquiries' },
      ] },
      { label: 'More', items: [
        { href: '/welfare/member', icon: 'wallet', label: 'My welfare' },
        { href: '/support', icon: 'help', label: 'Developer support', section: 'support' },
      ] },
    ];
  }
  if (role === 'accountant') {
    return [
      { label: 'Overview', items: [{ href: '/dashboard', icon: 'home', label: 'Finance overview' }] },
      { label: 'Finance', items: [
        { href: '/finance', icon: 'fees', label: 'Fee ledger' },
        { href: '/finance/payments', icon: 'receipt', label: 'Payments' },
        { href: '/finance/balances', icon: 'wallet', label: 'Balances' },
        { href: '/finance/reports', icon: 'reports', label: 'Reports' },
        { href: '/payroll', icon: 'payroll', label: 'Payroll' },
      ] },
      { label: 'People', items: [
        { href: '/staff', icon: 'staff', label: 'Staff' },
        { href: '/complaints', icon: 'complaints', label: 'Complaints & inquiries' },
      ] },
      { label: 'More', items: [
        { href: '/welfare/member', icon: 'wallet', label: 'My welfare' },
        { href: '/support', icon: 'help', label: 'Developer support', section: 'support' },
      ] },
    ];
  }
  if (role === 'developer') {
    return [
      { label: 'Overview', items: [{ href: '/dashboard', icon: 'home', label: 'System overview' }] },
      { label: 'Academics', items: [
        { href: '/learning', icon: 'book', label: 'E-learning' },
        { href: '/curriculum/assistant', icon: 'search', label: 'Curriculum assistant' },
        { href: '/schemes', icon: 'schemes', label: 'Schemes of work' },
        { href: '/curriculum', icon: 'curriculum', label: 'Curriculum sources' },
        { href: '/curriculum/upload-scheme', icon: 'upload', label: 'Upload scheme CSV' },
        { href: '/curriculum/upload', icon: 'file-text', label: 'Upload curriculum design' },
        { href: '/schemes/documents/upload', icon: 'upload', label: 'Upload scheme PDF' },
        { href: '/curriculum/dashboard', icon: 'chart-line', label: 'Coverage' },
        { href: '/lesson-plans', icon: 'lesson-plans', label: 'Lesson plans' },
      ] },
      { label: 'People', items: [
        { href: '/learners', icon: 'learners', label: 'Learners' },
        { href: '/staff', icon: 'staff', label: 'Staff' },
      ] },
      { label: 'System', items: [
        { href: '/dev', icon: 'dev', label: 'Developer tools' },
        { href: '/audit', icon: 'audit', label: 'Audit trail' },
        { href: '/complaints', icon: 'complaints', label: 'Complaints & inquiries' },
      ] },
      { label: 'More', items: [
        { href: '/pilot', icon: 'feedback', label: 'Pilot feedback & report' },
        { href: '/dev/support', icon: 'help', label: 'Developer support', section: 'support' },
      ] },
    ];
  }
  if (role === 'learner') {
    return [
      { label: 'My school', items: [
        { href: '/dashboard', icon: 'home', label: 'Today' },
        { href: '/learning', icon: 'book', label: 'E-learning' },
        { href: '/exams/my-results', icon: 'results', label: 'My results' },
        { href: '/timetable', icon: 'timetable', label: 'My timetable' },
        { href: '/attendance/learner/me', icon: 'attendance', label: 'My attendance' },
        { href: '/learners/profile', icon: 'user', label: 'My profile' },
        { href: '/complaints', icon: 'help', label: 'Complaints & inquiries' },
      ] },
      { label: 'More', items: [
        { href: '/support', icon: 'help', label: 'Developer support', section: 'support' },
      ] },
    ];
  }
  if (role === 'parent') {
    return [
      { label: 'My child', items: [
        { href: '/dashboard', icon: 'home', label: 'Today' },
        { href: '/learning', icon: 'book', label: 'E-learning' },
        { href: '/exams/my-results', icon: 'results', label: 'Report cards' },
        { href: '/attendance/learner/me', icon: 'attendance', label: 'Attendance' },
        { href: '/finance/my-statement', icon: 'fees', label: 'Fees' },
        { href: '/complaints', icon: 'mail', label: 'Contact the school' },
      ] },
      { label: 'More', items: [
        { href: '/support', icon: 'help', label: 'Developer support', section: 'support' },
        { href: '/diary', icon: 'chat', label: 'Teacher diary' },
      ] },
    ];
  }
  return [{ label: 'Overview', items: [{ href: '/dashboard', icon: 'home', label: 'Today' }] }];
}

const PRIMARY_TABS = {
  teacher: ['/dashboard', '/attendance', '/classes', '/learning'],
  senior_teacher: ['/dashboard', '/attendance', '/classes', '/learning'],
  non_teaching_staff: ['/dashboard', '/leave', '/complaints', '/welfare/member'],
  head_teacher: ['/dashboard', '/curriculum/dashboard', '/exams', '/learners'],
  deputy: ['/dashboard', '/exams', '/attendance/dashboard', '/lesson-plans/records'],
  director: ['/dashboard', '/exams', '/learners', '/finance'],
  secretary: ['/dashboard', '/learners', '/finance', '/exams'],
  accountant: ['/dashboard', '/finance', '/finance/payments', '/payroll'],
  developer: ['/dashboard', '/curriculum', '/dev', '/audit'],
  learner: ['/dashboard', '/exams/my-results', '/learning', '/timetable'],
  parent: ['/dashboard', '/learning', '/finance/my-statement'],
};

function sectionOf(item) {
  return item.section || (item.href ? item.href.replace(/^\//, '').split(/[/?]/)[0] : '');
}

function buildV2Navigation(user, userPrivileges, currentPath, notificationCounts) {
  const role = user && user.role ? user.role : '';
  const groups = roleGroups(role, user || {}, userPrivileges || [])
    .map(group => ({
      label: group.label,
      items: group.items
        .filter(item => item.when === undefined || item.when)
        .map(item => ({ ...item, section: sectionOf(item) })),
    }))
    .filter(group => group.items.length);
  groups.push({ label: 'Information', items: [{ ...PRIVACY, section: 'privacy' }] });

  const all = groups.flatMap(group => group.items);
  // Longest matching href wins so /exams/my-results does not also mark /exams active.
  let bestHref = '';
  for (const item of all) {
    const active = currentPath === item.href
      || (item.href !== '/dashboard' && currentPath && currentPath.startsWith(item.href + '/'));
    if (active && item.href.length > bestHref.length) bestHref = item.href;
  }
  const decorate = item => {
    const count = Number((notificationCounts || {})[item.section] || 0);
    return {
      ...item,
      active: item.href === bestHref,
      unread: count,
      unreadLabel: count > 99 ? '99+' : String(count),
    };
  };
  const decoratedGroups = groups.map(group => ({ ...group, items: group.items.map(decorate) }));
  const byHref = new Map();
  for (const group of decoratedGroups) for (const item of group.items) byHref.set(item.href, item);

  const preferred = (PRIMARY_TABS[role] || ['/dashboard']).map(href => byHref.get(href)).filter(Boolean);
  // Fallback when a conditional destination is hidden (e.g. teacher without a section).
  if (role !== 'parent' && preferred.length < 4) {
    for (const group of decoratedGroups) {
      for (const item of group.items) {
        if (preferred.length >= 4) break;
        if (!preferred.some(p => p.href === item.href)) preferred.push(item);
      }
    }
  }
  const tabs = preferred.slice(0, 4).map(item => ({
    ...item,
    tabLabel: role === 'parent' && item.href === '/finance/my-statement'
      ? 'Pay now'
      : (TAB_LABELS[item.href] || item.label.split(' ')[0]),
  }));
  const tabHrefs = new Set(tabs.map(t => t.href));
  const moreGroups = decoratedGroups
    .map(group => ({ label: group.label, items: group.items.filter(item => !tabHrefs.has(item.href)) }))
    .filter(group => group.items.length);
  const moreCount = moreGroups.reduce((sum, group) => {
    const seen = new Set();
    for (const item of group.items) seen.add(item.section);
    return sum + seen.size;
  }, 0);
  const moreUnread = moreGroups.some(group => group.items.some(item => item.unread > 0));
  const anyUnread = decoratedGroups.some(group => group.items.some(item => item.unread > 0));

  // Breadcrumb trail from the current path, labelled with known destinations.
  const segments = String(currentPath || '').split('?')[0].split('/').filter(Boolean);
  const crumbs = [];
  let href = '';
  for (let i = 0; i < segments.length; i++) {
    href += '/' + segments[i];
    const item = byHref.get(href);
    const label = item ? item.label : segments[i].replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    crumbs.push({ href, label, known: Boolean(item), last: i === segments.length - 1 });
  }

  return {
    role, groups: decoratedGroups, tabs, moreGroups, moreCount, moreUnread, anyUnread, crumbs,
    primaryActive: tabs.some(t => t.active),
  };
}

module.exports = { buildV2Navigation, PRIMARY_TABS, roleGroups };
