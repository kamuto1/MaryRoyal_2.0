'use strict';

const fs = require('node:fs');
const PDFDocument = require('pdfkit');
const { getSchoolCrestFilePath, getSchoolIdentity } = require('./school-identity');

const BLUE = '#173FBA';
const INK = '#14213A';
const MUTED = '#59677D';
const LINE = '#D9E1EE';

function money(value) {
  return `KES ${Number(value || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function generateMonthlyFinancePdf({ year, month, payments }) {
  const school = getSchoolIdentity();
  const logoPath = getSchoolCrestFilePath(school);
  const doc = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true, info: {
    Title: `Monthly Finance Report ${year}-${String(month).padStart(2, '0')}`,
    Author: school.name
  }});
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });
  const monthLabel = new Intl.DateTimeFormat('en-KE', { month: 'long' }).format(new Date(year, month - 1, 1));
  const total = payments.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const counts = payments.reduce((map, row) => {
    const key = String(row.method || 'Other').replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    map.set(key, (map.get(key) || 0) + Number(row.amount || 0));
    return map;
  }, new Map());

  const hasLogo = logoPath && fs.existsSync(logoPath);
  if (hasLogo) doc.image(logoPath, 36, 32, { fit: [52, 52] });
  const headingX = hasLogo ? 98 : 36;
  doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(17).text(school.name.toLocaleUpperCase('en'), headingX, 34, { width: doc.page.width - headingX - 36, ellipsis: true });
  doc.fillColor(MUTED).font('Helvetica').fontSize(8.5).text([school.address, school.phone, school.email].filter(Boolean).join(' · '), headingX, 57, { width: doc.page.width - headingX - 36, ellipsis: true });
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(11).text('MONTHLY FINANCE REPORT', headingX, 73);
  doc.fillColor(MUTED).font('Helvetica').fontSize(9).text(`${monthLabel} ${year}`, headingX, 89);
  doc.moveTo(36, 111).lineTo(doc.page.width - 36, 111).lineWidth(1.3).strokeColor(BLUE).stroke();

  doc.roundedRect(36, 126, doc.page.width - 72, 72, 9).fill('#EEF3FC');
  doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(8).text('TOTAL COLLECTED', 52, 143);
  doc.fillColor('#14653B').font('Helvetica-Bold').fontSize(22).text(money(total), 52, 158);
  doc.fillColor(MUTED).font('Helvetica').fontSize(9).text(`${payments.length} recorded transaction${payments.length === 1 ? '' : 's'}`, 370, 162, { width: 170, align: 'right' });

  let y = 220;
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(11).text('Collections by payment method', 36, y);
  y += 21;
  for (const [method, amount] of counts) {
    doc.fillColor(MUTED).font('Helvetica').fontSize(9).text(method, 42, y);
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(9).text(money(amount), 360, y, { width: 180, align: 'right' });
    y += 17;
  }

  y += 14;
  const drawTableHead = () => {
    doc.rect(36, y, doc.page.width - 72, 24).fill(BLUE);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5);
    doc.text('DATE', 44, y + 8, { width: 54 });
    doc.text('LEARNER / ADMISSION', 101, y + 8, { width: 190 });
    doc.text('METHOD', 296, y + 8, { width: 72 });
    doc.text('RECEIPT', 371, y + 8, { width: 76 });
    doc.text('AMOUNT', 450, y + 8, { width: 90, align: 'right' });
    y += 24;
  };
  drawTableHead();
  for (const row of payments) {
    if (y > doc.page.height - 62) { doc.addPage(); y = 36; drawTableHead(); }
    const date = row.payment_date instanceof Date ? row.payment_date : new Date(row.payment_date);
    const dateLabel = Number.isNaN(date.getTime()) ? String(row.payment_date || '') : new Intl.DateTimeFormat('en-KE', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Africa/Nairobi' }).format(date);
    doc.save().lineWidth(.4).strokeColor(LINE).moveTo(36, y + 29).lineTo(doc.page.width - 36, y + 29).stroke().restore();
    doc.fillColor(INK).font('Helvetica').fontSize(7.7).text(dateLabel, 44, y + 7, { width: 54 });
    doc.font('Helvetica-Bold').text(String(row.learner_name || 'Learner'), 101, y + 5, { width: 190, ellipsis: true });
    doc.fillColor(MUTED).font('Helvetica').fontSize(7).text(String(row.admission_no || row.class_name || ''), 101, y + 16, { width: 190, ellipsis: true });
    doc.fillColor(INK).font('Helvetica').fontSize(7.7).text(String(row.method || ''), 296, y + 7, { width: 72, ellipsis: true });
    doc.text(String(row.receipt_no || row.reference || '—'), 371, y + 7, { width: 76, ellipsis: true });
    doc.font('Helvetica-Bold').text(money(row.amount), 450, y + 7, { width: 90, align: 'right' });
    y += 30;
  }
  if (!payments.length) doc.fillColor(MUTED).font('Helvetica').fontSize(9).text('No payments were recorded for this month.', 42, y + 12);
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    const footerY = doc.page.height - 66;
    doc.moveTo(36, footerY).lineTo(doc.page.width - 36, footerY).lineWidth(.5).strokeColor(LINE).stroke();
    doc.fillColor(MUTED).font('Helvetica').fontSize(7).text(`${school.name} · Official finance report · Page ${i + 1} of ${range.count}`, 36, footerY + 9, { width: doc.page.width - 72, align: 'center' });
  }
  doc.end();
  return finished;
}

module.exports = { generateMonthlyFinancePdf };
