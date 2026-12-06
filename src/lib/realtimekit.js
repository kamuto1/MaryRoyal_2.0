'use strict';

const crypto = require('node:crypto');

const API_ORIGIN = 'https://api.cloudflare.com/client/v4';
const PARTICIPANT_TOKEN_TTL_MS = 60 * 60 * 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getRealtimeKitConfig() {
  const config = {
    accountId: (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim(),
    appId: (process.env.CLOUDFLARE_REALTIMEKIT_APP_ID || '').trim(),
    apiToken: (process.env.CLOUDFLARE_API_TOKEN || '').trim(),
    teacherPreset: (process.env.CLOUDFLARE_REALTIMEKIT_TEACHER_PRESET || 'group_call_host').trim(),
    learnerPreset: (process.env.CLOUDFLARE_REALTIMEKIT_LEARNER_PRESET || 'group_call_participant').trim()
  };

  if (!config.accountId || !config.appId || !config.apiToken) {
    throw new Error('Cloudflare RealtimeKit server settings are required.');
  }
  if (!/^[a-f\d]{32}$/i.test(config.accountId)) {
    throw new Error('CLOUDFLARE_ACCOUNT_ID must be a 32-character hexadecimal ID.');
  }
  if (!/^[a-z\d_-]{1,128}$/i.test(config.appId)) {
    throw new Error('CLOUDFLARE_REALTIMEKIT_APP_ID contains invalid characters.');
  }
  if (!config.teacherPreset.trim() || !config.learnerPreset.trim()) {
    throw new Error('RealtimeKit teacher and learner presets must be configured.');
  }

  return config;
}

function getApiPath(config, path) {
  return `/accounts/${encodeURIComponent(config.accountId)}/realtime/kit/${encodeURIComponent(config.appId)}${path}`;
}

async function requestRealtimeKit(config, method, path, body) {
  const response = await fetch(`${API_ORIGIN}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.apiToken}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10000)
  });

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`Cloudflare RealtimeKit returned an invalid response (HTTP ${response.status}).`);
  }

  if (!response.ok || payload?.success !== true) {
    const errorCode = Array.isArray(payload?.errors) ? payload.errors[0]?.code : null;
    throw new Error(
      `Cloudflare RealtimeKit request failed (HTTP ${response.status}${errorCode ? `, code ${errorCode}` : ''}).`
    );
  }

  return payload.data;
}

async function createRealtimeKitMeeting({ title }) {
  const config = getRealtimeKitConfig();
  const normalizedTitle = String(title || '').trim().slice(0, 180);
  if (normalizedTitle.length < 3) throw new TypeError('A meeting title is required.');

  const data = await requestRealtimeKit(
    config,
    'POST',
    getApiPath(config, '/meetings'),
    { title: normalizedTitle }
  );
  if (!UUID_PATTERN.test(data?.id || '')) {
    throw new Error('Cloudflare RealtimeKit did not return a valid meeting ID.');
  }
  return data.id;
}

async function createRealtimeKitParticipant({ meetingId, role, name }) {
  const config = getRealtimeKitConfig();
  if (!UUID_PATTERN.test(meetingId || '')) throw new TypeError('A valid meeting ID is required.');
  if (!['teacher', 'learner'].includes(role)) throw new TypeError('A teacher or learner role is required.');

  const presetName = role === 'learner' ? config.learnerPreset : config.teacherPreset;
  const participantName = String(name || '').trim().slice(0, 160) || 'School participant';
  const data = await requestRealtimeKit(
    config,
    'POST',
    getApiPath(config, `/meetings/${encodeURIComponent(meetingId)}/participants`),
    {
      custom_participant_id: crypto.randomUUID(),
      preset_name: presetName,
      name: participantName,
      token: { expires_on: new Date(Date.now() + PARTICIPANT_TOKEN_TTL_MS).toISOString() }
    }
  );

  if (typeof data?.token !== 'string' || !data.token) {
    throw new Error('Cloudflare RealtimeKit did not return a participant token.');
  }
  return data.token;
}

async function deactivateRealtimeKitMeeting(meetingId) {
  const config = getRealtimeKitConfig();
  if (!UUID_PATTERN.test(meetingId || '')) throw new TypeError('A valid meeting ID is required.');

  await requestRealtimeKit(
    config,
    'PATCH',
    getApiPath(config, `/meetings/${encodeURIComponent(meetingId)}`),
    { status: 'INACTIVE' }
  );
}

module.exports = {
  createRealtimeKitMeeting,
  createRealtimeKitParticipant,
  deactivateRealtimeKitMeeting,
  getRealtimeKitConfig
};
