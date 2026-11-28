'use strict';

function gradeLabel(grade) {
  if (grade == null || String(grade).trim() === '') return '';
  const raw = String(grade).trim();
  const normalized = raw.match(/^grade\s+(\d+)$/i)?.[1] ?? raw;
  const value = Number(normalized);
  if (value === 0) return 'PG / PP1 / PP2 (EYE)';
  return Number.isInteger(value) ? `Grade ${value}` : raw;
}

module.exports = { gradeLabel };
