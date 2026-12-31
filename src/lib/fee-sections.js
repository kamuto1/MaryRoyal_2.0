'use strict';

const FEE_SECTIONS = Object.freeze(['tuition', 'uniform', 'food', 'transport', 'activity', 'other']);

function normalizeFeeSections(input, { defaultToTuition = false } = {}) {
  let values = Array.isArray(input) ? input : input == null || input === '' ? [] : [input];
  values = values.flatMap((value) => String(value).split(',')).map((value) => value.trim().toLowerCase()).filter(Boolean);
  if (values.includes('all')) values = [...FEE_SECTIONS];
  const unique = [...new Set(values)];
  if (!unique.length && defaultToTuition) return ['tuition'];
  if (!unique.length || unique.some((value) => !FEE_SECTIONS.includes(value))) return null;
  return FEE_SECTIONS.filter((section) => unique.includes(section));
}

function formatFeeSections(value) {
  const sections = normalizeFeeSections(value, { defaultToTuition: true });
  return sections ? sections.map((section) => section[0].toUpperCase() + section.slice(1)).join(', ') : 'Tuition';
}

module.exports = { FEE_SECTIONS, normalizeFeeSections, formatFeeSections };
