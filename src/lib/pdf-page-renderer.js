'use strict';

/** Render PDF pages to PNG locally so documents open inside the app on any device. */
const fs = require('fs');
const pdfjs = require('pdfjs-dist/legacy/build/pdf.mjs');
const { createCanvas } = require('@napi-rs/canvas');

const cache = new Map();
const MAX_CACHE = 120;

function storedPdfPath(document) {
  const stored = String((document && document.file_path) || '').replace(/\\/g, '/');
  if (!/^\/?uploads\/scheme-work\/[A-Za-z0-9._-]+\.pdf$/i.test(stored)) return null;
  const root = require('path').resolve(__dirname, '..', '..', 'uploads', 'scheme-work');
  const filePath = require('path').resolve(root, require('path').basename(stored));
  return filePath.startsWith(root + require('path').sep) && fs.existsSync(filePath) ? filePath : null;
}

async function open(filePath) {
  const bytes = new Uint8Array(fs.readFileSync(filePath));
  return pdfjs.getDocument({ data: bytes, useSystemFonts: true, verbosity: 0 }).promise;
}

async function pdfPageCount(filePath) {
  const doc = await open(filePath);
  try { return doc.numPages; } finally { if (doc.destroy) await doc.destroy(); }
}

async function pdfPageTextStartsWith(filePath, pageNumber, text) {
  const needles = (Array.isArray(text) ? text : [text])
    .map((value) => String(value || '').trim().toLowerCase())
    .filter(Boolean);
  if (!needles.length) return false;
  const doc = await open(filePath);
  try {
    const pageNo = Math.max(1, Math.min(Number(pageNumber) || 1, doc.numPages));
    const page = await doc.getPage(pageNo);
    const content = await page.getTextContent();
    const pageText = content.items.map((item) => item.str || '').join(' ').replace(/\s+/g, ' ').trim().toLowerCase();
    return needles.some((needle) => pageText.startsWith(needle));
  } finally {
    if (doc.destroy) await doc.destroy();
  }
}

async function renderPdfPage(filePath, pageNumber, scale = 1.25) {
  const key = `${filePath}:${pageNumber}:${scale}`;
  if (cache.has(key)) return cache.get(key);
  const doc = await open(filePath);
  try {
    const pageNo = Math.max(1, Math.min(Number(pageNumber) || 1, doc.numPages));
    const page = await doc.getPage(pageNo);
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.floor(viewport.width), Math.floor(viewport.height));
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const png = canvas.toBuffer('image/png');
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(key, png);
    return png;
  } finally {
    if (doc.destroy) await doc.destroy();
  }
}

module.exports = { storedPdfPath, pdfPageCount, renderPdfPage, pdfPageTextStartsWith };
