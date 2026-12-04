import { describe, expect, it } from 'vitest';
import nunjucks from 'nunjucks';
import path from 'node:path';

const views = new nunjucks.Environment(
  new nunjucks.FileSystemLoader(path.resolve('src/views')),
  { autoescape: true, noCache: true }
);
views.addGlobal('icon', () => '');

const roleTabs = {
  teacher: ['/dashboard', '/attendance', '/learning/courses/manage'],
  senior_teacher: ['/dashboard', '/attendance', '/learning/courses/manage'],
  head_teacher: ['/dashboard', '/curriculum/dashboard', '/exams'],
  deputy: ['/dashboard', '/exams', '/attendance/dashboard'],
  director: ['/dashboard', '/exams/results', '/finance'],
  secretary: ['/dashboard', '/learners', '/finance'],
  accountant: ['/dashboard', '/finance', '/payroll'],
  developer: ['/dashboard', '/curriculum', '/dev'],
  non_teaching_staff: ['/dashboard', '/leave', '/welfare/member'],
  learner: ['/dashboard', '/exams/my-results', '/learning/courses'],
  parent: ['/dashboard', '/learning/assignments', '/finance/my-statement'],
};

describe('role-specific mobile navigation', () => {
  it.each(Object.entries(roleTabs))('renders three primary tabs for %s', (role, expected) => {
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
