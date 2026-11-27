'use strict';

/** Resolve common subject-name variants so the same scheme matches everywhere. */
const ALIASES = {
  english: ['english', 'english language', 'english language activities'],
  'english language': ['english language', 'english', 'english language activities'],
  'english language activities': ['english language activities', 'english', 'english language'],
  cre: ['cre', 'christian religious education', 'christian religious education activities', 'christian religious studies'],
  'christian religious education': ['christian religious education', 'christian religious education activities', 'cre'],
  'christian religious education activities': ['christian religious education activities', 'christian religious education', 'cre'],
  'christian religious studies': ['christian religious studies', 'cre'],
  science: ['science', 'integrated science', 'science and technology'],
  'integrated science': ['integrated science', 'science', 'science and technology'],
  'science and technology': ['science and technology', 'science', 'integrated science'],
  kiswahili: ['kiswahili', 'kiswahili language', 'kiswahili language activities'],
  'kiswahili language': ['kiswahili language', 'kiswahili', 'kiswahili language activities'],
  'kiswahili language activities': ['kiswahili language activities', 'kiswahili', 'kiswahili language'],
  'creative arts': ['creative arts', 'creative arts and sports', 'creative activities'],
  agriculture: ['agriculture', 'agriculture and nutrition'],
  'agriculture and nutrition': ['agriculture and nutrition', 'agriculture'],
  'social studies': ['social studies', 'social science']
};

function sameSubject(a, b) {
  const norm = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const x = norm(a);
  const y = norm(b);
  if (x === y) return true;
  const group = ALIASES[x] || [x];
  return group.includes(y);
}

module.exports = { sameSubject, ALIASES };
