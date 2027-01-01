'use strict';

const PDFDocument = require('pdfkit');
const fs = require('node:fs');
const { getSchoolCrestFilePath, getSchoolIdentity } = require('./school-identity');

function generateAdmissionFormPdf({ learner, guardians = [], schoolName, schoolAddress, logoPath }) {
  const school = getSchoolIdentity();
  schoolName = schoolName || school.name;
  schoolAddress = schoolAddress || school.address;
  logoPath = logoPath || getSchoolCrestFilePath(school);
  const doc = new PDFDocument({ size: 'A4', margin: 42, bufferPages: true, info: { Title: `Admission form - ${learner.full_name}`, Author: schoolName } });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });
  const left = 42; const right = 553; const width = right - left;
  let y = 38;
  const blue = '#1748C8'; const ink = '#18243A'; const muted = '#596B85'; const pale = '#EEF3FF'; const line = '#D8E1F0';

  function pageHeader() {
    if (logoPath && fs.existsSync(logoPath)) doc.image(logoPath, left, y, { fit: [52, 52] });
    doc.fillColor(blue).font('Helvetica-Bold').fontSize(17).text(String(schoolName).toUpperCase(), 108, y + 4, { width: 335 });
    doc.fillColor(muted).font('Helvetica').fontSize(9).text(schoolAddress, 108, y + 27, { width: 335 });
    doc.roundedRect(458, y + 2, 95, 30, 7).fill(pale);
    doc.fillColor(blue).font('Helvetica-Bold').fontSize(8).text('OFFICIAL RECORD', 463, y + 12, { width: 85, align: 'center' });
    y += 64;
    doc.moveTo(left, y).lineTo(right, y).lineWidth(2).strokeColor(blue).stroke();
    y += 15;
  }

  function ensureRoom(height) {
    if (y + height <= 755) return;
    doc.addPage();
    y = 34;
    pageHeader();
  }

  function section(title, fields) {
    ensureRoom(44);
    doc.roundedRect(left, y, width, 25, 5).fill(pale);
    doc.fillColor(blue).font('Helvetica-Bold').fontSize(10).text(title, left + 10, y + 8, { width: width - 20 });
    y += 32;
    for (let i = 0; i < fields.length; i += 2) {
      const group = fields.slice(i, i + 2);
      const cells = group.map(([label, value]) => {
        const valueText = String(value ?? '').trim() || 'Not recorded';
        const cellWidth = (width - 12) / 2;
        const valueHeight = doc.heightOfString(valueText, { width: cellWidth - 20, font: 'Helvetica', fontSize: 9, lineGap: 1 });
        return { label, valueText, cellWidth, height: Math.max(38, valueHeight + 23) };
      });
      const rowHeight = Math.max(...cells.map(cell => cell.height));
      ensureRoom(rowHeight + 4);
      cells.forEach((cell, index) => {
        const x = left + index * ((width + 12) / 2);
        doc.roundedRect(x, y, cell.cellWidth, rowHeight, 4).fillAndStroke('#FFFFFF', line);
        doc.fillColor(muted).font('Helvetica-Bold').fontSize(6.5).text(String(cell.label).toUpperCase(), x + 9, y + 7, { width: cell.cellWidth - 18 });
        doc.fillColor(ink).font('Helvetica').fontSize(9).text(cell.valueText, x + 9, y + 18, { width: cell.cellWidth - 18, height: rowHeight - 22, lineGap: 1 });
      });
      y += rowHeight + 5;
    }
    y += 5;
  }

  pageHeader();
  doc.fillColor(ink).font('Helvetica-Bold').fontSize(16).text('LEARNER ADMISSION FORM', left, y);
  y += 22;
  doc.fillColor(muted).font('Helvetica').fontSize(8).text(`Admission no. ${learner.admission_no || 'Pending'}  ·  Prepared ${new Intl.DateTimeFormat('en-KE', { dateStyle: 'long', timeZone: 'Africa/Nairobi' }).format(new Date())}`, left, y);
  y += 22;
  section('LEARNER IDENTITY', [
    ['Full name', learner.full_name], ['Admission number', learner.admission_no], ['Class / grade', [learner.class_name, learner.grade].filter(Boolean).join(' · ')],
    ['Date of birth', learner.dob ? new Date(learner.dob).toLocaleDateString('en-KE', { timeZone: 'Africa/Nairobi' }) : ''], ['Gender', learner.gender], ['Nationality', learner.nationality],
    ['Birth certificate / UPI', [learner.birth_cert_no, learner.nemis_upi].filter(Boolean).join(' · ')], ['Previous school', learner.previous_school], ['Status', learner.status]
  ]);
  (guardians.length ? guardians : [null]).forEach((guardian, index) => section(`${index === 0 ? 'PRIMARY' : 'ADDITIONAL'} PARENT / GUARDIAN`, [
    ['Full name', guardian?.full_name], ['Relationship', guardian?.relationship], ['Phone', guardian?.phone], ['Email', guardian?.email], ['ID number', guardian?.id_number], ['Occupation', guardian?.occupation]
  ]));
  section('RESIDENCE, HEALTH AND SUPPORT', [
    ['Residence', learner.residence], ['Nearest landmark', learner.nearest_landmark], ['Transport', learner.transport_mode],
    ['Emergency contact', [learner.emergency_name, learner.emergency_phone].filter(Boolean).join(' · ')], ['Allergies', learner.allergies || 'None recorded'],
    ['Medical / learning support', learner.chronic_conditions || learner.medical_notes || learner.special_needs || 'None recorded']
  ]);
  ensureRoom(76);
  y += 14;
  doc.moveTo(left, y + 30).lineTo(280, y + 30).strokeColor(muted).lineWidth(.7).stroke();
  doc.moveTo(315, y + 30).lineTo(right, y + 30).stroke();
  doc.fillColor(muted).font('Helvetica').fontSize(8).text('Parent / guardian signature and date', left, y + 35, { width: 238, align: 'center' });
  doc.text('Head teacher approval and stamp', 315, y + 35, { width: 238, align: 'center' });

  const range = doc.bufferedPageRange();
  for (let page = range.start; page < range.start + range.count; page += 1) {
    doc.switchToPage(page);
    doc.fillColor(muted).font('Helvetica').fontSize(7).text(`${schoolName} · Confidential learner admission record`, left, 774, { width, align: 'center' });
  }
  doc.end();
  return done;
}

module.exports = { generateAdmissionFormPdf };
