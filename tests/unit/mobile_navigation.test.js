import { describe, expect, it } from 'vitest';
import nunjucks from 'nunjucks';
import path from 'node:path';

const views = new nunjucks.Environment(
  new nunjucks.FileSystemLoader(path.resolve('src/views')),
  { autoescape: true, noCache: true }
);
views.addGlobal('icon', () => '');

const roleTabs = {
  teacher: ['/dashboard', '/curriculum/assistant', '/attendance', '/learning/courses/manage'],
  senior_teacher: ['/dashboard', '/curriculum/assistant', '/attendance', '/learning/courses/manage'],
  head_teacher: ['/dashboard', '/curriculum/dashboard', '/exams', '/staff'],
  deputy: ['/dashboard', '/exams', '/attendance/dashboard', '/exams/results'],
  director: ['/dashboard', '/exams/results', '/staff', '/finance'],
  secretary: ['/dashboard', '/learners', '/finance', '/learners/admissions'],
  accountant: ['/dashboard', '/finance', '/payroll', '/staff'],
  developer: ['/dashboard', '/curriculum', '/dev', '/audit'],
  non_teaching_staff: ['/dashboard', '/leave', '/welfare/member', '/support'],
  learner: ['/dashboard', '/exams/my-results', '/timetable', '/learners/profile'],
  parent: ['/dashboard', '/learning/assignments', '/finance/my-statement', '/exams/my-results'],
};

describe('role-specific mobile navigation', () => {
  it.each(Object.entries(roleTabs))('renders four allowed tabs for %s', (role, expected) => {
    const markup = views.render('partials/tabs.njk', {
      user: { role },
      currentPath: '/dashboard',
      notificationCounts: {},
    });
    const hrefs = Array.from(markup.matchAll(/<a href="([^"]+)"/g), match => match[1]);
    const currentPages = Array.from(markup.matchAll(/aria-current="page"/g));

    expect(hrefs).toEqual(expected);
    expect(currentPages).toHaveLength(1);
  });
});
