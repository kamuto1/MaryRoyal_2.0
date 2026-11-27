import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool, query, queryOne, authQuery, authQueryOne } from '../../src/db/connection';
import { generateDeviceHash } from '../../src/routes/feedback';

describe('Anonymous Feedback Privacy & Security (Acceptance Check 6)', () => {
  let insertedFeedbackId = null;

  beforeAll(async () => {
    // Insert a test feedback submission
    const res = await authQuery(
      `INSERT INTO feedback_submissions (category, body, status)
       VALUES ('suggestion', 'Test anonymous suggestion for playground upgrade', 'unread')
       RETURNING id`
    );
    insertedFeedbackId = res.rows[0].id;
  });

  afterAll(async () => {
    if (insertedFeedbackId) {
      await authQuery(`DELETE FROM feedback_submissions WHERE id = $1`, [insertedFeedbackId]);
    }
  });

  it('guarantees that feedback_submissions table contains NO user_id column', async () => {
    const colCheck = await query(
      `SELECT column_name 
       FROM information_schema.columns 
       WHERE table_name = 'feedback_submissions'`
    );
    const columns = colCheck.rows.map(r => r.column_name.toLowerCase());

    expect(columns).not.toContain('user_id');
    expect(columns).not.toContain('sender_id');
    expect(columns).not.toContain('author_id');
    expect(columns).not.toContain('profile_id');
  });

  it('guarantees that feedback_submissions table contains NO IP address or device identifier column', async () => {
    const colCheck = await query(
      `SELECT column_name 
       FROM information_schema.columns 
       WHERE table_name = 'feedback_submissions'`
    );
    const columns = colCheck.rows.map(r => r.column_name.toLowerCase());

    expect(columns).not.toContain('ip');
    expect(columns).not.toContain('ip_address');
    expect(columns).not.toContain('device_id');
    expect(columns).not.toContain('mac_address');
    expect(columns).not.toContain('fingerprint');
  });

  it('verifies that an inserted feedback record has no identifiable links', async () => {
    expect(await queryOne(`SELECT * FROM feedback_submissions WHERE id = $1`, [insertedFeedbackId])).toBeNull();
      const record = await authQueryOne(
      `SELECT * FROM feedback_submissions WHERE id = $1`,
      [insertedFeedbackId]
    );

    expect(record).toBeDefined();
    expect(record.category).toBe('suggestion');
    expect(record.body).toBe('Test anonymous suggestion for playground upgrade');

    // Only allow expected safe columns
    const allowedKeys = ['id', 'category', 'body', 'status', 'created_at', 'updated_at'];
    for (const key of Object.keys(record)) {
      expect(allowedKeys).toContain(key);
    }
  });

  it('generates non-reversible, daily-salted hashes for rate limiting', () => {
    const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
    const date1 = '2026-11-19';
    const date2 = '2026-11-20';

    const hash1 = generateDeviceHash(userAgent, date1);
    const hash2 = generateDeviceHash(userAgent, date2);

    expect(hash1).toHaveLength(64); // SHA-256 hex string
    expect(hash2).toHaveLength(64);
    expect(hash1).not.toBe(hash2); // Different day produces completely different hash
  });
});
