import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { authenticateTestUser } from './auth-helper.js';
import { authQuery, authQueryOne } from '../../src/db/connection';

describe('Private developer support', () => {
  let requester;
  let secondUser;
  let developer;
  let conversationId;
  let ticketNumber;
  let requesterId;

  beforeAll(async () => {
    requester = await authQueryOne(`SELECT id FROM profiles WHERE username = 'learner'`);
    requesterId = requester.id;
    await authQuery(`DELETE FROM developer_support_tickets`);
    await authQuery(`DELETE FROM developer_support_messages`);
    await authQuery(`DELETE FROM developer_support_conversations`);
  });

  afterAll(async () => {
    await authQuery(`DELETE FROM developer_support_tickets`);
    await authQuery(`DELETE FROM developer_support_messages`);
    await authQuery(`DELETE FROM developer_support_conversations`);
  });

  it('lets every non-developer role use the same private support page', async () => {
    for (const username of [
      'director', 'headteacher', 'deputy', 'seniorteacher', 'teacher',
      'secretary', 'accountant', 'staff', 'learner', 'parent'
    ]) {
      const agent = await authenticateTestUser(username);
      const page = await agent.get('/support');
      expect(page.status, username).toBe(200);
      expect(page.text).toContain('Private developer support');
    }

    const developerAgent = await authenticateTestUser('dev');
    expect((await developerAgent.get('/support')).status).toBe(302);
    expect((await developerAgent.get('/dev/support')).status).toBe(200);
  });

  it('keeps conversations private to the requester and Developer', async () => {
    const agent = await authenticateTestUser('learner');
    secondUser = await authenticateTestUser('parent');
    developer = await authenticateTestUser('dev');

    const newRequestPage = await agent.get('/support?new=1');
    expect(newRequestPage.text).toContain('Subject');
    expect(newRequestPage.text).toContain('What do you need help with?');
    expect(newRequestPage.text).not.toContain('support-priority');
    expect(newRequestPage.text).not.toContain('Urgency');

    const response = await agent.post('/support').send({
      subject: 'Cannot open my timetable',
      body: 'The timetable page gives me an error when I sign in.'
    });
    expect(response.status).toBe(302);
    const match = response.headers.location.match(/[?&]id=([0-9a-f-]+)/i);
    expect(match).not.toBeNull();
    conversationId = match[1];

    const stored = await authQueryOne(
      `SELECT requester_id, priority, status
       FROM developer_support_conversations WHERE id = $1`,
      [conversationId]
    );
    expect(stored).toMatchObject({
      requester_id: requesterId,
      priority: 'normal',
      status: 'open'
    });

    const ownThread = await agent.get(`/support?id=${conversationId}`);
    expect(ownThread.status).toBe(200);
    expect(ownThread.text).toContain('The timetable page gives me an error');

    const otherThread = await secondUser.get(`/support?id=${conversationId}`);
    expect(otherThread.status).toBe(404);
    expect((await developer.get('/dev/support')).text).toContain('Cannot open my timetable');
  });

  it('supports replies, a resolution check, and a private evidence ticket on close', async () => {
    const agent = await authenticateTestUser('learner');
    const dev = await authenticateTestUser('dev');

    expect((await dev.post(`/dev/support/${conversationId}/reply`)
      .send({ body: 'I updated your timetable permissions. Please refresh and check again.' })).status).toBe(302);
    expect((await agent.get(`/support?id=${conversationId}`)).text)
      .toContain('I updated your timetable permissions');

    expect((await dev.post(`/dev/support/${conversationId}/ask-resolution`)).status).toBe(302);
    expect((await agent.get(`/support?id=${conversationId}`)).text)
      .toContain("Has the Developer's fix solved this?");

    expect((await agent.post(`/support/${conversationId}/confirmation`)
      .send({ answer: 'solved' })).status).toBe(302);
    expect((await dev.post(`/dev/support/${conversationId}/resolve`)
      .send({ resolution_summary: 'Corrected the class timetable permission and verified the page loads.' })).status)
      .toBe(302);

    const archived = await authQueryOne(
      `SELECT ticket_number, conversation_snapshot
       FROM developer_support_tickets WHERE conversation_id = $1`,
      [conversationId]
    );
    ticketNumber = archived.ticket_number;
    expect(ticketNumber).toMatch(/^MRS-SUP-\d{4}-\d{6}$/);
    expect(archived.conversation_snapshot.messages.length).toBeGreaterThanOrEqual(4);
    expect((await dev.get('/dev/support?view=tickets')).text).toContain(ticketNumber);
    expect((await agent.get(`/support?id=${conversationId}`)).text)
      .toContain('support evidence ticket has been saved');
    expect((await agent.post(`/support/${conversationId}/reply`)
      .send({ body: 'This is a late reply.' })).status).toBe(404);
    expect((await agent.get('/dev/support')).status).toBe(403);
  });
});
