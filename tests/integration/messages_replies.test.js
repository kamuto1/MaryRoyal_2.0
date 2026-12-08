import { authenticateTestUser } from './auth-helper.js';
import { afterAll, describe, expect, it } from 'vitest';
import app from '../../src/server';
import {
  authQuery, authQueryOne, queryAll, runWithSecurityContext
} from '../../src/db/connection';

const messageBody = `Private reply fixture ${Date.now()}`;
const replyBody = `Leadership reply ${Date.now()}`;
let messageId;

async function loginAs(username) {
  return authenticateTestUser(username, 'password');
}

afterAll(async () => {
  if (!messageId) return;
  await authQuery(`DELETE FROM anonymous_teacher_message_replies WHERE message_id=$1`, [messageId]);
  await authQuery(`DELETE FROM anonymous_teacher_messages WHERE id=$1`, [messageId]);
});

describe('Anonymous staff message replies', () => {
  it('lets leadership reply privately and the sender retrieve it with an access code', async () => {
    const teacher = await loginAs('teacher');
    const submitted = await teacher.post('/messages').type('form').send({
      category: 'concern',
      body: messageBody
    });

    expect(submitted.status).toBe(200);
    expect(submitted.text).toContain('Save your reply access code');
    expect(submitted.text).toContain('can only be read by the Director and Head Teacher');
    const teacherDashboard = await teacher.get('/dashboard');
    expect(teacherDashboard.text).toContain('Private message to leadership');
    const codeMatch = submitted.text.match(/id="reply-access-code"[^>]*value="([A-Za-z0-9_-]{32})"/);
    expect(codeMatch).not.toBeNull();
    const replyAccessCode = codeMatch[1];

    const message = await authQueryOne(
      `SELECT id, reply_key_hash FROM anonymous_teacher_messages WHERE body=$1`,
      [messageBody]
    );
    expect(message).not.toBeNull();
    expect(message.reply_key_hash).toHaveLength(64);
    expect(message.reply_key_hash).not.toBe(replyAccessCode);
    messageId = message.id;

    const teacherProfile = await authQueryOne(
      `SELECT id FROM profiles WHERE username='teacher'`
    );
    const auditStart = new Date(Date.now() - 5000).toISOString();
    const senderAudit = await authQuery(
      `SELECT id FROM audit_log
       WHERE actor_id=$1 AND action='SYSTEM_ACTIVITY'
         AND created_at >= $2::timestamptz
         AND after_data->>'route' = '/messages'`,
      [teacherProfile.id, auditStart]
    );
    expect(senderAudit.rows).toHaveLength(0);

    const director = await loginAs('director');
    const inbox = await director.get('/messages');
    expect(inbox.status).toBe(200);
    expect(inbox.text).toContain(messageBody);
    expect(inbox.text).toContain('Reply privately to sender');
    const headTeacher = await loginAs('headteacher');
    const headTeacherInbox = await headTeacher.get('/messages');
    expect(headTeacherInbox.status).toBe(200);
    expect(headTeacherInbox.text).toContain(messageBody);
    const headTeacherDashboard = await headTeacher.get('/dashboard');
    expect(headTeacherDashboard.text).toContain('Private message inbox');

    const deputyProfile = await authQueryOne(`SELECT id FROM profiles WHERE username='deputy'`);
    const deputyRows = await runWithSecurityContext(
      { id: deputyProfile.id, role: 'deputy' },
      () => queryAll(`SELECT id FROM anonymous_teacher_messages WHERE id=$1`, [message.id])
    );
    expect(deputyRows).toHaveLength(0);

    const deputy = await loginAs('deputy');
    expect((await deputy.get('/messages')).status).toBe(403);
    const developer = await loginAs('dev');
    expect((await developer.get('/messages')).status).toBe(403);

    const sentReply = await director.post(`/messages/${message.id}/reply`).type('form').send({
      body: replyBody
    });
    expect(sentReply.status).toBe(302);

    const replies = await authQueryOne(
      `SELECT body FROM anonymous_teacher_message_replies WHERE message_id=$1`,
      [message.id]
    );
    expect(replies.body).toBe(replyBody);

    const thread = await teacher.post('/messages/replies').type('form').send({
      reply_access_code: replyAccessCode
    });
    expect(thread.status).toBe(200);
    expect(thread.text).toContain(messageBody);
    expect(thread.text).toContain(replyBody);

    const invalidCode = await teacher.post('/messages/replies').type('form').send({
      reply_access_code: 'A'.repeat(32)
    });
    expect(invalidCode.status).toBe(404);
  });

  it('does not allow teaching staff to post replies', async () => {
    const teacher = await loginAs('teacher');
    const response = await teacher.post('/messages/not-a-message/reply').type('form').send({
      body: 'Unauthorized reply'
    });
    expect(response.status).toBe(403);
  });
});
