'use strict';

const fs = require('node:fs');
const path = require('node:path');
const PDFDocument = require('pdfkit');
const { getSchoolCrestFilePath, getSchoolIdentity } = require('./school-identity');
const SCHOOL_BLUE = '#002EA8';
const PAGE_MARGIN = 34;
const CELL_PADDING = 5;

function safeText(value, fallback = '-') {
  const text = String(value ?? '').trim();
  return text || fallback;
}

function tableColumns(contentWidth) {
  return [
    { title: 'Date', key: 'date', fraction: 0.09 },
    { title: 'Strand & Sub-strand', key: 'strand', fraction: 0.2 },
    { title: 'Work Covered / Outcomes', key: 'work', fraction: 0.25 },
    { title: 'Status / New Date', key: 'status', fraction: 0.14 },
    { title: 'Reflection / Remarks', key: 'reflection', fraction: 0.19 },
    { title: 'Teacher', key: 'teacher', fraction: 0.13 }
  ].map(column => ({ ...column, width: contentWidth * column.fraction }));
}

function drawHeader(doc, metadata, columns) {
  const school = getSchoolIdentity();
  const logoPath = getSchoolCrestFilePath(school);
  const contentWidth = doc.page.width - PAGE_MARGIN * 2;
  let y = PAGE_MARGIN;

  if (logoPath && fs.existsSync(logoPath)) doc.image(logoPath, PAGE_MARGIN, y - 2, { fit: [46, 46] });
  doc.fillColor(SCHOOL_BLUE).font('Helvetica-Bold').fontSize(18)
    .text(school.name.toLocaleUpperCase('en'), PAGE_MARGIN, y, { width: contentWidth, align: 'center' });
  y += 22;
  doc.fillColor('#333333').font('Helvetica').fontSize(9)
    .text(school.address, PAGE_MARGIN, y, { width: contentWidth, align: 'center' });
  y += 15;
  doc.fillColor('#111111').font('Helvetica-Bold').fontSize(13)
    .text("TEACHER'S RECORD OF WORK", PAGE_MARGIN, y, { width: contentWidth, align: 'center' });
  y += 22;

  const meta = [
    ['Class', metadata.className],
    ['Learning Area', metadata.subject],
    ['Teacher', metadata.teacher],
    ['Year', metadata.year]
  ];
  const metaWidth = contentWidth / meta.length;
  meta.forEach(([label, value], index) => {
    const x = PAGE_MARGIN + index * metaWidth;
    doc.fillColor('#555555').font('Helvetica-Bold').fontSize(8)
      .text(label.toUpperCase(), x, y, { width: metaWidth - 8 });
    doc.fillColor('#111111').font('Helvetica-Bold').fontSize(10)
      .text(safeText(value), x, y + 11, { width: metaWidth - 8 });
  });
  y += 31;
  doc.strokeColor(SCHOOL_BLUE).lineWidth(1.5)
    .moveTo(PAGE_MARGIN, y).lineTo(PAGE_MARGIN + contentWidth, y).stroke();
  y += 10;

  drawTableHeader(doc, columns, y);
  return y + 25;
}

function drawTableHeader(doc, columns, y) {
  let x = PAGE_MARGIN;
  doc.font('Helvetica-Bold').fontSize(8);
  for (const column of columns) {
    doc.rect(x, y, column.width, 25).fill(SCHOOL_BLUE);
    doc.fillColor('#FFFFFF').text(column.title, x + CELL_PADDING, y + 6, {
      width: column.width - CELL_PADDING * 2,
      height: 15,
      align: 'left'
    });
    x += column.width;
  }
}

function rowValues(record) {
  const work = record.objectives || record.activities || '-';
  const deliveryStatus = String(record.status || '').replace(/_/g, ' ');
  return {
    date: record.plan_date || '-',
    strand: [record.strand_title, record.sub_strand_title].filter(Boolean).join('\n') || '-',
    work: record.record_source === 'curriculum_assistant' ? `Curriculum Assistant\n${work}` : work,
    status: [deliveryStatus, record.covered_on ? `Taught: ${record.covered_on}` : '',
      record.rescheduled_to ? `Rescheduled: ${record.rescheduled_to}` : ''].filter(Boolean).join('\n') || record.covered_on || 'In Progress',
    reflection: [record.reflection ? `Reflection: ${record.reflection}` : '',
      record.remarks ? `Remarks: ${record.remarks}` : ''].filter(Boolean).join('\n') || '-',
    teacher: record.teacher_name || '-'
  };
}

function drawRecordRow(doc, record, columns, y) {
  const values = rowValues(record);
  const heights = columns.map(column => {
    doc.font('Helvetica').fontSize(8);
    return doc.heightOfString(safeText(values[column.key]), {
      width: column.width - CELL_PADDING * 2,
      lineGap: 1
    });
  });
  const rowHeight = Math.max(24, Math.max(...heights) + CELL_PADDING * 2);
  let x = PAGE_MARGIN;

  for (const column of columns) {
    doc.rect(x, y, column.width, rowHeight).lineWidth(0.5).strokeColor('#777777').stroke();
    doc.fillColor('#111111').font('Helvetica').fontSize(8)
      .text(safeText(values[column.key]), x + CELL_PADDING, y + CELL_PADDING, {
        width: column.width - CELL_PADDING * 2,
        height: rowHeight - CELL_PADDING * 2,
        lineGap: 1
      });
    x += column.width;
  }
  return y + rowHeight;
}

function addSignatures(doc, metadata, columns, y) {
  const contentWidth = doc.page.width - PAGE_MARGIN * 2;
  const footerStart = doc.page.height - PAGE_MARGIN - 18;
  const blockHeight = 62;
  if (y + blockHeight > footerStart) {
    doc.addPage();
    y = drawHeader(doc, metadata, columns);
  }

  y += 20;
  const halfWidth = contentWidth / 2;
  doc.fillColor('#111111').font('Helvetica-Bold').fontSize(9)
    .text('Subject Teacher Signature: __________________________', PAGE_MARGIN, y, { width: halfWidth - 12 });
  doc.text('Head Teacher Remarks / Stamp: _______________________', PAGE_MARGIN + halfWidth, y, { width: halfWidth });
  y += 28;
  doc.font('Helvetica').fontSize(9)
    .text('Date: __________________', PAGE_MARGIN, y, { width: halfWidth - 12 });
  doc.text('Date Checked: __________________', PAGE_MARGIN + halfWidth, y, { width: halfWidth });
}

function drawFooters(doc) {
  const range = doc.bufferedPageRange();
  for (let pageIndex = range.start; pageIndex < range.start + range.count; pageIndex += 1) {
    doc.switchToPage(pageIndex);
    doc.fillColor('#555555').font('Helvetica').fontSize(8)
      .text(`Page ${pageIndex + 1} of ${range.count}`, PAGE_MARGIN, doc.page.height - PAGE_MARGIN - 10, {
        width: doc.page.width - PAGE_MARGIN * 2,
        align: 'right'
      });
  }
}

function createRecordsOfWorkPdf({ className, subject, teacher, year, records = [] }) {
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margins: { top: PAGE_MARGIN, bottom: PAGE_MARGIN, left: PAGE_MARGIN, right: PAGE_MARGIN },
    bufferPages: true,
    compress: true
  });
  const metadata = {
    className: safeText(className),
    subject: safeText(subject),
    teacher: safeText(teacher),
    year: safeText(year)
  };
  const columns = tableColumns(doc.page.width - PAGE_MARGIN * 2);

  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.once('error', reject);
    doc.once('end', () => resolve(Buffer.concat(chunks)));

    let y = drawHeader(doc, metadata, columns);
    const entries = records.length ? records : [{
      plan_date: '',
      strand_title: '',
      sub_strand_title: '',
      objectives: 'No saved lesson plans or coverage records found for this class and learning area.',
      covered_on: '', status: '', reflection: '', rescheduled_to: '',
      teacher_name: ''
    }];

    for (const record of entries) {
      const height = Math.max(24, ...columns.map(column => {
        doc.font('Helvetica').fontSize(8);
        const values = rowValues(record);
        return doc.heightOfString(safeText(values[column.key]), {
          width: column.width - CELL_PADDING * 2,
          lineGap: 1
        }) + CELL_PADDING * 2;
      }));
      const bottom = doc.page.height - PAGE_MARGIN - 24;
      if (y + height > bottom) {
        doc.addPage();
        y = drawHeader(doc, metadata, columns);
      }
      y = drawRecordRow(doc, record, columns, y);
    }

    addSignatures(doc, metadata, columns, y);
    drawFooters(doc);
    doc.end();
  });
}

module.exports = { createRecordsOfWorkPdf };
