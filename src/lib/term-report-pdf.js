'use strict';

const fs = require('node:fs');
const PDFDocument = require('pdfkit');
const { getSchoolCrestFilePath, getSchoolIdentity } = require('./school-identity');
const BLUE = '#002EA8';
const INK = '#17243B';
const MUTED = '#5E6B80';
const RULE = '#D5DFEC';
const TINT = '#EEF3FC';
const MARGIN = 34;

function generateTermReportPdf(reportInput) {
  const reports = Array.isArray(reportInput) ? reportInput : [reportInput];
  const firstReport = reports[0];
  const school = getSchoolIdentity();
  const logoPath = getSchoolCrestFilePath(school);
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: {
    Title: `Term ${firstReport.term} Report Cards`,
    Author: school.name
  }});
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });

  for (let reportIndex = 0; reportIndex < reports.length; reportIndex += 1) {
  if (reportIndex > 0) doc.addPage({ size: 'A4', margin: 0 });
  const report = reports[reportIndex];
  const width = doc.page.width - MARGIN * 2;
  if (logoPath && fs.existsSync(logoPath)) doc.image(logoPath, MARGIN, 34, { fit: [48, 48] });
  const headingX = MARGIN + (logoPath && fs.existsSync(logoPath) ? 58 : 0);
  doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(16)
    .text(school.name.toLocaleUpperCase('en'), headingX, 35, { width: width - (headingX - MARGIN) - 170 });
  doc.fillColor(MUTED).font('Helvetica').fontSize(7.8)
    .text([school.address, school.phone].filter(Boolean).join(' · '), headingX, 57, { width: width - (headingX - MARGIN) - 65 });
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(10)
    .text(`TERM ${report.term} LEARNER REPORT · ${report.year}`, MARGIN + 58, 72, { width: width - 65 });
  doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(9)
    .text(report.learner.class_name || '', MARGIN + width - 130, 40, { width: 130, align: 'right' });
  doc.fillColor(MUTED).font('Helvetica').fontSize(8)
    .text(report.learner.admission_no || '', MARGIN + width - 130, 55, { width: 130, align: 'right' });
  doc.moveTo(MARGIN, 99).lineTo(MARGIN + width, 99).lineWidth(1.4).strokeColor(BLUE).stroke();

  const learnerY = 104;
  const learnerHeight = 42;
  doc.roundedRect(MARGIN, learnerY, width, learnerHeight, 6).fillAndStroke(TINT, RULE);
  const details = [
    ['LEARNER', report.learner.full_name],
    ['CLASS TEACHER', report.learner.class_teacher_name || '—'],
    ['ATTENDANCE', `${report.attendance.present} present / ${report.attendance.recorded} recorded`]
  ];
  const detailWidth = width / details.length;
  details.forEach(([label, value], index) => {
    const x = MARGIN + 10 + index * detailWidth;
    doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(7).text(label, x, learnerY + 9, { width: detailWidth - 16 });
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(8.5).text(String(value), x, learnerY + 23, { width: detailWidth - 16, ellipsis: true });
  });

  const cardsY = 154;
  const cardGap = 8;
  const cardWidth = (width - cardGap * 2) / 3;
  report.stages.forEach((stage, index) => {
    const x = MARGIN + index * (cardWidth + cardGap);
    const summary = report.stageSummaries[stage.key];
    doc.roundedRect(x, cardsY, cardWidth, 43, 6).fillAndStroke('#FFFFFF', RULE);
    doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(7).text(stage.label.toUpperCase(), x + 9, cardsY + 8, { width: cardWidth - 18 });
    doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(12)
      .text(summary.average === null ? (summary.available ? 'Awaiting marks' : 'Not recorded') : `${summary.average}%`, x + 9, cardsY + 18, { width: cardWidth - 18 });
    doc.fillColor(MUTED).font('Helvetica').fontSize(7)
      .text(summary.average === null ? `${summary.marked} learning areas marked` : `${summary.grade} · ${summary.marked} learning areas`, x + 9, cardsY + 33, { width: cardWidth - 18 });
  });

  let y = 211;
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(9).text('LEARNING AREA PROGRESS', MARGIN, y);
  y += 15;
  const columns = [158, 91, 91, 91, width - 431];
  const headers = ['Learning area', 'Opening', 'Midterm', 'End term', 'Term progress'];
  const tableX = MARGIN;
  const headHeight = 22;
  doc.rect(tableX, y, width, headHeight).fill(BLUE);
  let x = tableX;
  headers.forEach((header, i) => {
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7)
      .text(header.toUpperCase(), x + 6, y + 7, { width: columns[i] - 12, align: i ? 'center' : 'left' });
    x += columns[i];
  });
  y += headHeight;

  report.subjects.forEach((subject, rowIndex) => {
    const subjectHeight = Math.max(20, doc.heightOfString(subject.name, { width: columns[0] - 14, font: 'Helvetica-Bold', fontSize: 7.5 }) + 8);
    doc.rect(tableX, y, width, subjectHeight).fill(rowIndex % 2 ? '#FFFFFF' : '#F7F9FD');
    doc.rect(tableX, y + subjectHeight - 0.5, width, 0.5).fill(RULE);
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(8)
      .text(subject.name, tableX + 7, y + 5, { width: columns[0] - 14, height: subjectHeight - 6, lineBreak: false, ellipsis: true });
    let cellX = tableX + columns[0];
    report.stages.forEach((stage, index) => {
      const mark = subject.results[stage.key];
      const value = mark ? `${mark.score}/${mark.max_marks}\n${mark.grade} · ${mark.percentage}%` : '—';
      doc.fillColor(mark ? INK : MUTED).font(mark ? 'Helvetica-Bold' : 'Helvetica').fontSize(mark ? 7 : 8)
        .text(value, cellX + 3, y + (mark ? 3 : 6), { width: columns[index + 1] - 6, align: 'center', height: subjectHeight - 4 });
      cellX += columns[index + 1];
    });
    const overall = subject.average === null ? '—' : `${subject.average}%\n${subject.grade}`;
    doc.fillColor(subject.average === null ? MUTED : BLUE).font('Helvetica-Bold').fontSize(7)
      .text(overall, cellX + 3, y + (subject.average === null ? 6 : 3), { width: columns[4] - 6, align: 'center', height: subjectHeight - 4 });
    y += subjectHeight;
  });

  y += 8;
  doc.roundedRect(MARGIN, y, width, 30, 6).fillAndStroke(TINT, RULE);
  doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.5).text('OVERALL TERM PROGRESS', MARGIN + 10, y + 11);
  doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(11)
    .text(report.overallAverage === null ? 'Awaiting assessment results' : `${report.overallAverage}% · ${report.overallGrade}`,
      MARGIN + width / 2, y + 9, { width: width / 2 - 10, align: 'right' });
  y += 40;

  doc.fillColor(INK).font('Helvetica-Bold').fontSize(7.5).text('TEACHER COMMENT', MARGIN, y);
  y += 11;
  doc.roundedRect(MARGIN, y, width, 37, 5).fillAndStroke('#FFFFFF', RULE);
  doc.fillColor(INK).font('Helvetica').fontSize(8)
    .text(report.overallComment, MARGIN + 10, y + 10, { width: width - 20, height: 22, ellipsis: true });
  y += 49;

  const signatureWidth = (width - 42) / 2;
  [['CLASS TEACHER', report.learner.class_teacher_name || ''], ['HEAD TEACHER', '']].forEach(([label, name], index) => {
    const sx = MARGIN + index * (signatureWidth + 42);
    doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(7).text(label, sx, y, { width: signatureWidth });
    if (name) doc.fillColor(INK).font('Helvetica').fontSize(8).text(name, sx, y + 12, { width: signatureWidth });
    doc.moveTo(sx, y + 30).lineTo(sx + signatureWidth, y + 30).lineWidth(0.7).strokeColor(RULE).stroke();
    doc.fillColor(MUTED).font('Helvetica').fontSize(7).text('Signature & date', sx, y + 34, { width: signatureWidth });
  });

  doc.fillColor(MUTED).font('Helvetica').fontSize(7)
    .text(school.address ? `${school.name} · ${school.address}` : school.name, MARGIN, doc.page.height - 34, { width, align: 'center' });
  }

  doc.end();
  return finished;
}

module.exports = { generateTermReportPdf };
