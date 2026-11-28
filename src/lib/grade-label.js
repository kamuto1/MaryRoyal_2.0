'use strict';

function gradeLabel(grade) {
  if (grade == null || String(grade).trim() === '') return '';
  const value = Number(grade);
  if (value === 0) return 'PG / PP1 / PP2 (EYE)';
  return Number.isInteger(value) ? `Grade ${value}` : String(grade ?? '');
}

module.exports = { gradeLabel };
