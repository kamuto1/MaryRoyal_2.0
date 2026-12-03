'use strict';

const crypto = require('crypto');
const path = require('path');
const JSZip = require('jszip');
const multer = require('multer');
const fileStorage = require('./file-storage');

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 5;
const FILE_TYPES = new Map([
  ['.pdf', 'application/pdf'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'], ['.webp', 'image/webp']
]);

const uploadLearningFiles = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES, fields: 40, parts: MAX_FILES + 40 }
});

function safeFileName(value) {
  const base = path.basename(String(value || '').replace(/\\/g, '/'))
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[^\p{L}\p{N} ._()-]/gu, '_')
    .trim()
    .slice(0, 180);
  return base && base !== '.' ? base : 'learning-file';
}

async function detectContentType(file) {
  const extension = path.extname(file.originalname || '').toLowerCase();
  const expected = FILE_TYPES.get(extension);
  if (!expected || !Buffer.isBuffer(file.buffer) || !file.buffer.length || file.buffer.length > MAX_FILE_BYTES) {
    throw new Error('Choose a PDF, DOCX, XLSX, JPEG, PNG or WebP file under 8 MB.');
  }
  const buffer = file.buffer;
  let actual = null;
  if (extension === '.pdf' && buffer.subarray(0, 5).toString('ascii') === '%PDF-') actual = 'application/pdf';
  if ((extension === '.jpg' || extension === '.jpeg') && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) actual = 'image/jpeg';
  if (extension === '.png' && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) actual = 'image/png';
  if (extension === '.webp' && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') actual = 'image/webp';
  if (['.docx', '.xlsx'].includes(extension) && buffer.subarray(0, 4).toString('hex') === '504b0304') {
    try {
      const zip = await JSZip.loadAsync(buffer, { checkCRC32: false });
      const names = Object.keys(zip.files);
      const entries = Object.values(zip.files);
      const totalExpandedBytes = entries.reduce((sum, entry) => sum + Number(entry._data?.uncompressedSize || 0), 0);
      if (entries.length > 2048 || totalExpandedBytes > 64 * 1024 * 1024
          || entries.some(entry => Number(entry._data?.uncompressedSize || 0) > 16 * 1024 * 1024)) {
        throw new Error('The Office document contains oversized compressed content.');
      }
      const hasContentTypes = names.includes('[Content_Types].xml');
      const expectedRoot = extension === '.docx' ? 'word/document.xml' : 'xl/workbook.xml';
      const expectedType = extension === '.docx'
        ? /wordprocessingml\.document\.main\+xml/i
        : /spreadsheetml\.sheet\.main\+xml/i;
      const contentTypesEntry = hasContentTypes ? zip.file('[Content_Types].xml') : null;
      const contentTypes = contentTypesEntry && Number(contentTypesEntry._data?.uncompressedSize || 0) <= 256 * 1024
        ? await contentTypesEntry.async('string') : '';
      if (names.includes(expectedRoot) && expectedType.test(contentTypes)) {
        actual = extension === '.docx'
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      }
    } catch (_error) {
      actual = null;
    }
  }
  if (actual !== expected) throw new Error(`The file “${safeFileName(file.originalname)}” does not match its file type.`);
  return actual;
}

async function storeLearningFiles(files, { assignmentId, submissionId = null, learnerId = null, userId, version = null, role }) {
  const stored = [];
  try {
    for (const file of files || []) {
      const contentType = await detectContentType(file);
      const storagePath = `uploads/learning/${assignmentId}/${submissionId || 'resources'}/${crypto.randomUUID()}${path.extname(safeFileName(file.originalname)).toLowerCase()}`;
      await fileStorage.uploadPath(storagePath, file.buffer, contentType);
      stored.push({
        assignment_id: assignmentId,
        submission_id: submissionId,
        learner_id: learnerId,
        uploaded_by: userId,
        submission_version: version,
        file_role: role,
        storage_path: storagePath,
        file_name: safeFileName(file.originalname),
        content_type: contentType,
        size_bytes: file.size
      });
    }
    return stored;
  } catch (error) {
    await Promise.allSettled(stored.map(file => fileStorage.remove(file.storage_path)));
    throw error;
  }
}

async function removeLearningFiles(files) {
  await Promise.allSettled((files || []).map(file => fileStorage.remove(file.storage_path)));
}

module.exports = { MAX_FILE_BYTES, MAX_FILES, detectContentType, removeLearningFiles, safeFileName, storeLearningFiles, uploadLearningFiles };
