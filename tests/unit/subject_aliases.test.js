import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { sameSubject } = require('../../src/lib/subject-aliases.js');

describe('curriculum subject aliases', () => {
  it('matches the renamed CRE scheme to existing CRE labels', () => {
    expect(sameSubject('Christian Religious Education Activities', 'CRE')).toBe(true);
    expect(sameSubject('Christian Religious Education Activities', 'Christian Religious Education')).toBe(true);
  });

  it('matches Grade 4 curriculum learning areas to the school subject names', () => {
    expect(sameSubject('English Language', 'English')).toBe(true);
    expect(sameSubject('Kiswahili Language', 'Kiswahili')).toBe(true);
    expect(sameSubject('Science and Technology', 'Science')).toBe(true);
  });
});
