import { afterAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import request from 'supertest';
import { authenticateTestUser } from './auth-helper.js';
import { authQuery, authQueryOne } from '../../src/db/connection';

const require = createRequire(import.meta.url);
const { getRealtimeKitConfig, deactivateRealtimeKitMeeting } = require('../../src/lib/realtimekit');
const cloudflareMeetingId = '72905e33-bd6e-4d76-a658-ae108d0f70d5';
const accountId = 'a'.repeat(32);
const appId = 'realtimekit-test-app';
const title = `Live lesson ${Date.now()}`;
const apiCalls = [];
let participantSequence = 0;
let meetingId;
let externalMeetingId;
let meetingEnded = false;

vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', accountId);
vi.stubEnv('CLOUDFLARE_REALTIMEKIT_APP_ID', appId);
vi.stubEnv('CLOUDFLARE_API_TOKEN', 'test-cloudflare-api-token');
vi.stubEnv('CLOUDFLARE_REALTIMEKIT_TEACHER_PRESET', 'group_call_host');
vi.stubEnv('CLOUDFLARE_REALTIMEKIT_LEARNER_PRESET', 'group_call_participant');
vi.stubGlobal('fetch', vi.fn(async (input, init = {}) => {
  const url = new URL(String(input));
  const method = init.method || 'GET';
  const body = init.body ? JSON.parse(init.body) : null;
  apiCalls.push({
    url: url.toString(),
    path: url.pathname,
    method,
    headers: new Headers(init.headers),
    body
  });

  if (method === 'POST' && url.pathname.endsWith('/meetings')) {
    return new Response(JSON.stringify({ success: true, data: { id: cloudflareMeetingId } }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  }
  if (method === 'POST' && url.pathname.endsWith('/participants')) {
    participantSequence += 1;
    return new Response(JSON.stringify({
      success: true,
      data: { id: `participant-${participantSequence}`, token: `participant-token-${participantSequence}` }
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  }
  if (method === 'PATCH' && url.pathname.endsWith(`/${cloudflareMeetingId}`)) {
    return new Response(JSON.stringify({ success: true, data: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  }
  throw new Error(`Unexpected RealtimeKit API request: ${method} ${url.pathname}`);
}));

afterAll(async () => {
  if (externalMeetingId && !meetingEnded) {
    await deactivateRealtimeKitMeeting(externalMeetingId);
  }
  if (meetingId) await authQuery('DELETE FROM live_classrooms WHERE id = $1', [meetingId]);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('live classrooms', () => {
  it('creates RealtimeKit meetings and issues role-scoped participant tokens only to the assigned class', async () => {
    const teacher = await authenticateTestUser('teacher');
    const teacherId = (await authQueryOne("SELECT id FROM profiles WHERE username = 'teacher'")).id;
    const target = await authQueryOne(
      `SELECT class.id AS class_id, subject.id AS subject_id, learner_profile.username AS learner_username
       FROM class_subjects assignment
       JOIN classes class ON class.id = assignment.class_id
       JOIN subjects subject ON subject.id = assignment.subject_id
       JOIN learners learner ON learner.class_id = class.id AND learner.status = 'active'
       JOIN profiles learner_profile ON learner_profile.id = learner.user_id
       WHERE assignment.teacher_id = $1 AND learner.user_id <> $1
       ORDER BY class.id, subject.id LIMIT 1`,
      [teacherId]
    );
    expect(target).toBeTruthy();

    const liveClassesPage = await teacher.get('/learning/live');
    expect(liveClassesPage.status, liveClassesPage.text).toBe(200);
    expect(liveClassesPage.text).not.toMatch(/Grade\s+(\d+)\s*·\s*Grade\s+\1\s*·/);

    const created = await teacher.post('/learning/live').type('form').send({
      title,
      class_subject: `${target.class_id}:${target.subject_id}`
    });
    expect(created.status, created.text).toBe(302);
    meetingId = created.headers.location.match(/\/learning\/live\/([0-9a-f-]+)/i)?.[1];
    expect(meetingId).toBeTruthy();
    const meeting = await authQueryOne(
      'SELECT provider_meeting_id FROM live_classrooms WHERE id = $1',
      [meetingId]
    );
    externalMeetingId = meeting.provider_meeting_id;
    expect(externalMeetingId).toBe(cloudflareMeetingId);

    const createCall = apiCalls.find((call) => call.method === 'POST' && call.path.endsWith('/meetings'));
    expect(createCall.url).toContain(`/accounts/${accountId}/realtime/kit/${appId}/meetings`);
    expect(createCall.headers.get('authorization')).toBe('Bearer test-cloudflare-api-token');
    expect(createCall.body).toEqual({ title });

    const teacherPage = await teacher.get(`/learning/live/${meetingId}`);
    expect(teacherPage.status, teacherPage.text).toBe(200);
    expect(teacherPage.text).toContain('data-is-host="true"');
    expect(teacherPage.text).toContain('data-live-audio-unlock');
    expect(teacherPage.text).toContain('data-live-controls');
    expect(teacherPage.headers['content-security-policy']).toContain('wss://realtime.cloudflare.com');
    expect(teacherPage.headers['content-security-policy']).toContain('https://api.realtime.cloudflare.com');
    expect(teacherPage.headers['content-security-policy']).toContain('wss://api.realtime.cloudflare.com');
    expect(teacherPage.headers['content-security-policy']).toContain("img-src 'self' data: blob:");
    expect(teacherPage.text).toContain('/static/js/live-classroom.min.js');

    const teacherTokenResponse = await teacher.post(`/learning/live/${meetingId}/token`)
      .set('Accept', 'application/json')
      .send({});
    expect(teacherTokenResponse.status, teacherTokenResponse.text).toBe(200);
    expect(teacherTokenResponse.body).toEqual({ token: 'participant-token-1' });
    expect(JSON.stringify(teacherTokenResponse.body)).not.toContain('test-cloudflare-api-token');

    const teacherParticipantCall = apiCalls.find((call) => call.path.endsWith('/participants'));
    expect(teacherParticipantCall.body).toMatchObject({
      preset_name: 'group_call_host',
      name: expect.any(String),
      token: { expires_on: expect.any(String) }
    });
    expect(teacherParticipantCall.body.custom_participant_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
    expect(Date.parse(teacherParticipantCall.body.token.expires_on) - Date.now()).toBeLessThan(60 * 60 * 1000);

    const learner = await authenticateTestUser(target.learner_username);
    const learnerPage = await learner.get(`/learning/live/${meetingId}`);
    expect(learnerPage.status, learnerPage.text).toBe(200);
    expect(learnerPage.text).toContain('data-is-host="false"');
    expect(learnerPage.text).toContain('data-teacher-name=');
    expect(learnerPage.text).toContain('data-live-screen');
    expect(learnerPage.text).toContain('data-live-hand');
    expect(learnerPage.text).toContain('✋ Raise hand');
    expect(learnerPage.text).toContain('🔊 Enable lesson sound');
    const learnerTokenResponse = await learner.post(`/learning/live/${meetingId}/token`)
      .set('Accept', 'application/json')
      .send({});
    expect(learnerTokenResponse.status, learnerTokenResponse.text).toBe(200);
    expect(learnerTokenResponse.body).toEqual({ token: 'participant-token-2' });
    const learnerParticipantCall = apiCalls.filter((call) => call.path.endsWith('/participants'))[1];
    expect(learnerParticipantCall.body.preset_name).toBe('group_call_participant');

    const otherClassLearner = await authQueryOne(
      `SELECT profile.username
       FROM learners learner JOIN profiles profile ON profile.id = learner.user_id
       WHERE learner.status = 'active' AND learner.class_id <> $1
       ORDER BY profile.username LIMIT 1`,
      [target.class_id]
    );
    if (otherClassLearner) {
      const outsider = await authenticateTestUser(otherClassLearner.username);
      expect((await outsider.get(`/learning/live/${meetingId}`)).status).toBe(404);
      const deniedToken = await outsider.post(`/learning/live/${meetingId}/token`)
        .set('Accept', 'application/json')
        .send({});
      expect(deniedToken.status).toBe(404);
    }

    const ended = await teacher.post(`/learning/live/${meetingId}/end`)
      .set('Accept', 'application/json')
      .send({});
    expect(ended.status, ended.text).toBe(200);
    meetingEnded = true;
    const deactivateCall = apiCalls.find((call) => call.method === 'PATCH');
    expect(deactivateCall.body).toEqual({ status: 'INACTIVE' });
    expect((await teacher.post(`/learning/live/${meetingId}/token`)
      .set('Accept', 'application/json')
      .send({})).status).toBe(409);
  });

  it('requires an authenticated school account to access live classrooms', async () => {
    const response = await request(require('../../src/server')).get('/learning/live');
    expect(response.status).toBe(302);
  });

  it('lets deputy management accounts open the live classes page', async () => {
    const deputy = await authenticateTestUser('deputy');
    const response = await deputy.get('/learning/live');
    expect(response.status, response.text).toBe(200);
    expect(response.text).toContain('Live classes');
  });

  it('requires explicit Cloudflare settings in every environment', () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    expect(() => getRealtimeKitConfig()).toThrow('Cloudflare RealtimeKit server settings are required.');
  });
});
