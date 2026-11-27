'use strict';

const { createClient } = require('@supabase/supabase-js');

const BUCKET = process.env.SUPABASE_STORAGE_BUCKET || 'mrs-school-private';
let supabase;

function getClient() {
  if (supabase) return supabase;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase Storage is not configured.');
  supabase = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
  return supabase;
}

function normalizeKey(value) {
  const key = String(value || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!key || key.split('/').some(segment => !segment || segment === '.' || segment === '..')) return null;
  return key;
}

function keyFromUploadPath(value) {
  const path = String(value || '').replace(/\\/g, '/');
  if (!/^\/?uploads\/[A-Za-z0-9._/-]+$/i.test(path)) return null;
  const key = normalizeKey(path);
  return key && key.startsWith('uploads/') ? key : null;
}

async function upload(key, buffer, contentType, options = {}) {
  const safeKey = normalizeKey(key);
  if (!safeKey || !Buffer.isBuffer(buffer)) throw new Error('Invalid file upload.');
  const { data, error } = await getClient().storage.from(BUCKET).upload(safeKey, buffer, {
    contentType: contentType || 'application/octet-stream',
    cacheControl: '0',
    upsert: Boolean(options.upsert)
  });
  if (error) throw error;
  return data.path;
}

async function uploadPath(path, buffer, contentType, options = {}) {
  const key = keyFromUploadPath(path);
  if (!key) throw new Error('Invalid stored upload path.');
  return upload(key, buffer, contentType, options);
}

async function download(key) {
  const safeKey = normalizeKey(key);
  if (!safeKey) return null;
  const { data, error } = await getClient().storage.from(BUCKET).download(safeKey);
  if (error) {
    if (error.statusCode === '404' || error.status === 404) return null;
    throw error;
  }
  return {
    buffer: Buffer.from(await data.arrayBuffer()),
    contentType: data.type || 'application/octet-stream'
  };
}

async function downloadPath(path) {
  const key = keyFromUploadPath(path);
  return key ? download(key) : null;
}

async function remove(key) {
  const safeKey = normalizeKey(key);
  if (!safeKey) return;
  const { error } = await getClient().storage.from(BUCKET).remove([safeKey]);
  if (error) throw error;
}

async function list(prefix, limit = 100) {
  const safePrefix = prefix ? normalizeKey(prefix) : '';
  if (prefix && !safePrefix) throw new Error('Invalid storage prefix.');
  const { data, error } = await getClient().storage.from(BUCKET).list(safePrefix, {
    limit: Math.max(1, Math.min(Number(limit) || 100, 1000)),
    sortBy: { column: 'name', order: 'desc' }
  });
  if (error) throw error;
  return data || [];
}

module.exports = { BUCKET, download, downloadPath, keyFromUploadPath, list, normalizeKey, remove, upload, uploadPath };
