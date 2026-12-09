import { afterAll, describe, expect, it } from 'vitest';
import { authenticateTestUser } from './auth-helper.js';
import { authQuery, authQueryOne } from '../../src/db/connection';

const directMessage = `Director complaint ${Date.now()}`;
const adminMessage = `Director administration complaint ${Date.now()}`;
const complaintIds = [];
const notificationIds = [];

afterAll(async () => {
  if (notificationIds.length) {
    await authQuery('DELETE FROM user_notifications WHERE id = ANY($1::uuid[])', [notificationIds]);
  }
  if (complaintIds.length) {
    await authQuery('DELETE FROM audit_log WHERE table_name = $1 AND record_id = ANY($2::uuid[])', ['complaints', complaintIds]);
    await authQuery('DELETE FROM complaints WHERE id = ANY($1::uuid[])', [complaintIds]);
  }
});

describe('complaint submissions', () => {
  it('lets the Director submit to leadership or send a complaint directly to an active user', async () => {
    const director = await authenticateTestUser('director');
    const teacher = await authenticateTestUser('teacher');
    const teacherProfile = await authQueryOne("SELECT id, full_name FROM profiles WHERE username = 'teacher'");
    const teacherId = teacherProfile.id;

    const form = await director.get('/complaints/new');
    expect(form.status, form.text).toBe(200);
    expect(form.text).toContain('id="to-user-id"');

    const directSubmission = await director.post('/complaints/new').type('form').send({
      body: directMessage,
      to_user_id: teacherId
    });
    expect(directSubmission.status).toBe(302);
    const directComplaint = await authQueryOne(
      'SELECT id, to_user_id FROM complaints WHERE body = $1',
      [directMessage]
    );
    complaintIds.push(directComplaint.id);
    expect(directComplaint.to_user_id).toBe(teacherId);
    const notification = await authQueryOne(
      `SELECT id FROM user_notifications
       WHERE user_id = $1 AND section = 'complaints'
         AND message = 'A new complaint has been sent to you by the Director.'
       ORDER BY created_at DESC LIMIT 1`,
      [teacherId]
    );
    if (notification) notificationIds.push(notification.id);

    const teacherInbox = await teacher.get('/complaints');
    expect(teacherInbox.status, teacherInbox.text).toBe(200);
    expect(teacherInbox.text).toContain(directMessage);
    const directorInbox = await director.get('/complaints');
    expect(directorInbox.text).toContain(`Sent to ${teacherProfile.full_name}`);

    const leadershipSubmission = await director.post('/complaints/new').type('form').send({
      body: adminMessage
    });
    expect(leadershipSubmission.status).toBe(302);
    const leadershipComplaint = await authQueryOne(
      'SELECT id, to_user_id FROM complaints WHERE body = $1',
      [adminMessage]
    );
    complaintIds.push(leadershipComplaint.id);
    expect(leadershipComplaint.to_user_id).toBeNull();
    expect((await director.get('/complaints')).text).toContain(adminMessage);
  });
});
