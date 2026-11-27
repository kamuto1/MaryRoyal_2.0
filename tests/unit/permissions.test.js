import { describe, it, expect } from 'vitest';
import {
  canEditLearner,
  canViewFinance,
  canManageFees,
  canViewPayroll,
  requireRole
} from '../../src/middleware/auth';

describe('Role & Permissions Matrix (Section 5)', () => {
  const roles = ['developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'teacher', 'non_teaching_staff', 'secretary', 'accountant', 'learner', 'parent'];
  function createMockReqRes(role) {
    const req = { session: { user: { role, id: 'test-id' } }, originalUrl: '/test' };
    let status = 200;
    let renderedView = null;
    let redirectedTo = null;
    let nextCalled = false;

    const res = {
      status(s) { status = s; return this; },
      render(view) { renderedView = view; return this; },
      redirect(url) { redirectedTo = url; return this; }
    };
    const next = () => { nextCalled = true; };

    return { req, res, next, getStatus: () => status, isNext: () => nextCalled };
  }

  it('recognizes all 11 master-task roles in the route role guard', () => {
    for (const role of roles) {
      const { req, res, next, isNext } = createMockReqRes(role);
      requireRole(...roles)(req, res, next);
      expect(isNext(), `Expected ${role} to be recognized`).toBe(true);
    }
  });

  describe('Learner profile edit permission', () => {
    it('allows Secretary, Head Teacher, and Developer to edit learner profiles', () => {
      for (const role of ['secretary', 'head_teacher', 'developer']) {
        const { req, res, next, isNext } = createMockReqRes(role);
        canEditLearner(req, res, next);
        expect(isNext(), `Expected role ${role} to be allowed`).toBe(true);
      }
    });

    it('denies Teacher, Learner, Parent, Accountant, Deputy from editing learner profiles', () => {
      for (const role of ['teacher', 'senior_teacher', 'non_teaching_staff', 'learner', 'parent', 'accountant', 'deputy']) {
        const { req, res, next, getStatus, isNext } = createMockReqRes(role);
        canEditLearner(req, res, next);
        expect(isNext(), `Expected role ${role} to be denied`).toBe(false);
        expect(getStatus()).toBe(403);
      }
    });
  });

  describe('Finance view permission', () => {
    it('allows Accountant, Director, Head Teacher, Secretary, and Developer', () => {
      for (const role of ['accountant', 'director', 'head_teacher', 'secretary', 'developer']) {
        const { req, res, next, isNext } = createMockReqRes(role);
        canViewFinance(req, res, next);
        expect(isNext(), `Expected role ${role} to be allowed`).toBe(true);
      }
    });

    it('denies Teacher, Learner, Parent from viewing full finance', () => {
      for (const role of ['teacher', 'senior_teacher', 'non_teaching_staff', 'learner', 'parent']) {
        const { req, res, next, getStatus, isNext } = createMockReqRes(role);
        canViewFinance(req, res, next);
        expect(isNext()).toBe(false);
        expect(getStatus()).toBe(403);
      }
    });
  });

  describe('Fee structure management permission', () => {
    // Stage E Ground Rule: fee structure editable only by Director and Head Teacher; Accountant records payments
    it('allows Director and Head Teacher only', () => {
      for (const role of ['director', 'head_teacher']) {
        const { req, res, next, isNext } = createMockReqRes(role);
        canManageFees(req, res, next);
        expect(isNext()).toBe(true);
      }
    });

    it('denies Accountant, Developer, Secretary, Teacher, Learner, Parent from setting fee structures', () => {
      for (const role of ['accountant', 'developer', 'secretary', 'teacher', 'learner', 'parent']) {
        const { req, res, next, getStatus, isNext } = createMockReqRes(role);
        canManageFees(req, res, next);
        expect(isNext()).toBe(false);
        expect(getStatus()).toBe(403);
      }
    });
  });

  describe('Payroll statutory permission', () => {
    // DEC-011: Developer cannot read payroll. Stricter rule applied. Owner decision.
    it('allows Head Teacher, Director, and Accountant only (not Developer per DEC-011)', () => {
      for (const role of ['head_teacher', 'director', 'accountant']) {
        const { req, res, next, isNext } = createMockReqRes(role);
        canViewPayroll(req, res, next);
        expect(isNext(), `Expected ${role} to be allowed`).toBe(true);
      }
    });

    it('denies Developer, Secretary, Teacher, Deputy, Learner, Parent from payroll details (DEC-011)', () => {
      for (const role of ['developer', 'secretary', 'teacher', 'deputy', 'senior_teacher', 'non_teaching_staff', 'learner', 'parent']) {
        const { req, res, next, getStatus, isNext } = createMockReqRes(role);
        canViewPayroll(req, res, next);
        expect(isNext(), `Expected ${role} to be denied`).toBe(false);
        expect(getStatus()).toBe(403);
      }
    });
  });
});
