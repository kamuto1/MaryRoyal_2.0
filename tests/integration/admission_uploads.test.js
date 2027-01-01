import { beforeAll, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { authenticateTestUser } from './auth-helper.js';
import { authQueryOne } from '../../src/db/connection';
import { createRequire } from 'node:module';

const app = (await import('../../src/server')).default;
const require = createRequire(import.meta.url);
const fileStorage = require('../../src/lib/file-storage.js');
const ONE_PIXEL_PNG = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#ffffff' } }).png().toBuffer();

beforeAll(() => {
  vi.spyOn(fileStorage, 'uploadPath').mockImplementation(async path => path);
  vi.spyOn(fileStorage, 'remove').mockResolvedValue(undefined);
});

describe('admission document uploads', () => {
  it('saves a passport photo and birth certificate to a draft', async () => {
    const secretary = await authenticateTestUser('secretary');
    const response = await secretary.post('/learners/admit').set('Accept', 'text/html')
      .field('action', 'save_draft')
      .field('full_name', 'Upload Draft Verification')
      .attach('photo', ONE_PIXEL_PNG, { filename: 'learner.png', contentType: 'image/png' })
      .attach('birth_cert', Buffer.from('%PDF-1.4\n% test file\n'), { filename: 'birth-certificate.pdf', contentType: 'application/pdf' });
    expect(response.status).toBe(302);
    const draft = await authQueryOne(`SELECT photo_path, birth_cert_path FROM admissions WHERE learner_data->>'full_name'=$1 ORDER BY created_at DESC LIMIT 1`, ['Upload Draft Verification']);
    expect(draft.photo_path).toMatch(/^\/uploads\/photo-/);
    expect(draft.birth_cert_path).toMatch(/^\/uploads\/cert-/);
  });

  it('shows file type and size errors on the form instead of a server error', async () => {
    const secretary = await authenticateTestUser('secretary');
    const response = await secretary.post('/learners/admit').set('Accept', 'text/html')
      .field('action', 'save_draft')
      .field('full_name', 'Invalid Upload Verification')
      .attach('photo', Buffer.from('not an image'), { filename: 'learner.txt', contentType: 'text/plain' });
    expect(response.status).toBe(200);
    expect(response.text).toContain('Learner photo must be a JPG, PNG or WebP image.');
    expect(response.text).toContain('id="photo"');
  });

  it('shows an inline error for a corrupt image uploaded with an allowed extension', async () => {
    const secretary = await authenticateTestUser('secretary');
    const response = await secretary.post('/learners/admit')
      .field('action', 'save_draft')
      .field('full_name', 'Corrupt Upload Verification')
      .attach('photo', Buffer.from('not really a PNG'), { filename: 'learner.png', contentType: 'image/png' });
    expect(response.status).toBe(200);
    expect(response.text).toContain('Choose a valid JPG, PNG or WebP image.');
  });
});
