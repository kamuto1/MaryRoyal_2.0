'use strict';

const fs = require('node:fs');
const PDFDocument = require('pdfkit');
const { getSchoolCrestFilePath, getSchoolIdentity } = require('./school-identity');
const BLUE = '#002EA8';
const BLUE_LIGHT = '#EEF3FF';
const BORDER = '#CFD9EA';
const TEXT = '#1A1A1A';
const MUTED = '#59647A';

function timeLabel(value) {
  return String(value || '').substring(0, 5);
}

function createClassTimetablePdf({ classInfo, sectionLabel, periods, days, slots }) {
  const school = getSchoolIdentity();
  const logoPath = getSchoolCrestFilePath(school);

  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: 0,
    info: {
      Title: `${classInfo.name} Weekly Timetable`,
      Author: school.name
    }
  });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const result = new Promise((resolve, reject) => {
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });

  const left = 32;
  const right = doc.page.width - 32;
  const tableWidth = right - left;
  const dayWidth = 66;
  const periodWidth = (tableWidth - dayWidth) / periods.length;

  const hasLogo = logoPath && fs.existsSync(logoPath);
  if (hasLogo) doc.image(logoPath, left, 24, { fit: [54, 54] });
  const headingX = hasLogo ? left + 66 : left;
  doc.font('Helvetica-Bold').fontSize(17).fillColor(BLUE)
    .text(school.name.toLocaleUpperCase('en'), headingX, 27, { width: right - headingX, ellipsis: true });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED)
    .text([school.address, school.email, school.phone].filter(Boolean).join('  |  '), headingX, 50, { width: right - headingX, ellipsis: true });
  doc.font('Helvetica-Bold').fontSize(12).fillColor(TEXT)
    .text('WEEKLY CLASS TIMETABLE', left, 88, { width: tableWidth, align: 'center' });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED)
    .text(`${classInfo.name}  |  ${sectionLabel}  |  Class Teacher: ${classInfo.class_teacher_name || 'Unassigned'}`,
      left, 105, { width: tableWidth, align: 'center' });

  const headerY = 128;
  const headerHeight = 48;
  const rowHeight = 58;
  const headers = [
    { label: 'DAY', start: '', end: '', isBreak: false },
    ...periods
  ];
  let columnX = left;
  headers.forEach((period, index) => {
    const width = index === 0 ? dayWidth : periodWidth;
    const isBreak = Boolean(period.isBreak);
    doc.save()
      .rect(columnX, headerY, width, headerHeight)
      .fillAndStroke(isBreak ? '#F3F5F8' : BLUE_LIGHT, BORDER)
      .restore();
    doc.font('Helvetica-Bold').fontSize(index === 0 ? 8 : 7.2)
      .fillColor(isBreak ? MUTED : BLUE)
      .text(period.label, columnX + 3, headerY + 9, {
        width: width - 6,
        height: 18,
        align: 'center',
        lineBreak: true,
        ellipsis: true
      });
    if (period.start && period.end) {
      doc.font('Helvetica').fontSize(6.7).fillColor(MUTED)
        .text(`${timeLabel(period.start)}-${timeLabel(period.end)}`, columnX + 2, headerY + 31, {
          width: width - 4,
          align: 'center',
          lineBreak: false
        });
    }
    columnX += width;
  });

  days.forEach((day, rowIndex) => {
    const y = headerY + headerHeight + rowIndex * rowHeight;
    let x = left;
    doc.save().rect(x, y, dayWidth, rowHeight).fillAndStroke(BLUE_LIGHT, BORDER).restore();
    doc.font('Helvetica-Bold').fontSize(8).fillColor(TEXT)
      .text(day.name, x + 3, y + 23, { width: dayWidth - 6, align: 'center' });
    x += dayWidth;

    periods.forEach(period => {
      const width = periodWidth;
      const isBreak = Boolean(period.isBreak);
      doc.save()
        .rect(x, y, width, rowHeight)
        .fillAndStroke(isBreak ? '#F7F8FA' : '#FFFFFF', BORDER)
        .restore();
      if (isBreak) {
        doc.font('Helvetica').fontSize(7).fillColor(MUTED)
          .text(period.label, x + 3, y + 22, {
            width: width - 6,
            align: 'center',
            lineBreak: true,
            ellipsis: true
          });
      } else {
        const slot = slots.find(item =>
          Number(item.day_of_week) === Number(day.id)
          && timeLabel(item.start_time) === timeLabel(period.start)
        );
        if (slot) {
          doc.font('Helvetica-Bold').fontSize(7).fillColor(BLUE)
            .text(slot.subject_name || 'Subject', x + 3, y + 8, {
              width: width - 6,
              height: 22,
              align: 'center',
              lineBreak: true,
              ellipsis: true
            });
          doc.font('Helvetica').fontSize(6.5).fillColor(MUTED)
            .text(slot.teacher_name || 'No teacher assigned', x + 3, y + 34, {
              width: width - 6,
              height: 16,
              align: 'center',
              lineBreak: true,
              ellipsis: true
            });
        } else {
          doc.font('Helvetica').fontSize(8).fillColor(MUTED)
            .text('-', x + 3, y + 24, { width: width - 6, align: 'center' });
        }
      }
      x += width;
    });
  });

  doc.save().lineWidth(0.6).strokeColor(BORDER)
    .moveTo(left, doc.page.height - 30).lineTo(right, doc.page.height - 30).stroke().restore();
  doc.font('Helvetica').fontSize(7.5).fillColor(MUTED)
    .text(`${school.name}  |  Weekly class timetable`, left, doc.page.height - 23, {
      width: tableWidth,
      align: 'center',
      lineBreak: false
    });
  doc.end();
  return result;
}

module.exports = { createClassTimetablePdf };
