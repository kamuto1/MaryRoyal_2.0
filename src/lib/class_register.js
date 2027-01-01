const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  ImageRun,
  PageNumber,
  PageOrientation,
  Packer,
  Paragraph,
  SectionType,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalMergeType,
  WidthType
} = require('docx');
const { queryAll } = require('../db/connection');
const { getSchoolCrestFilePath, getSchoolIdentity } = require('./school-identity');

const DEFAULT_ROWS = 74;
const DAY_LABELS = ['M', 'T', 'W', 'T', 'F'];
const BLUE = '002EA8';
const LIGHT_BLUE = 'E8EEFB';
const DOCX_PAGE_WIDTH = 11906;
const DOCX_PAGE_HEIGHT = 16838;
const DOCX_TABLE_WIDTH = 16000;
const DOCX_NO_WIDTH = 400;
const DOCX_NAME_WIDTH = 2500;
const DOCX_DAY_WIDTH = Math.floor((DOCX_TABLE_WIDTH - DOCX_NO_WIDTH - DOCX_NAME_WIDTH) / 50);
const REGISTER_ACCESS_ROLES = ['director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary'];

function normalizeWeeks(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 20 ? parsed : null;
}

function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function normalizeDate(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value || '').slice(0, 10);
}

function getDayIndex(dateValue, termStart, weeks) {
  const date = normalizeDate(dateValue);
  if (!isIsoDate(date) || !isIsoDate(termStart) || date < termStart) return -1;

  const start = new Date(`${termStart}T00:00:00Z`);
  const current = new Date(`${date}T00:00:00Z`);
  const startDay = (start.getUTCDay() + 6) % 7;
  start.setUTCDate(start.getUTCDate() - startDay);
  const dayOffset = Math.floor((current - start) / 86400000);
  const weekOffset = Math.floor(dayOffset / 7);
  const weekday = dayOffset % 7;
  if (weekday > 4 || weekOffset >= weeks) return -1;
  return weekOffset * 5 + weekday;
}

function displayStatus(status) {
  if (status === 'transferred') return 'Transferred';
  if (status === 'graduated') return 'Graduated';
  if (status === 'inactive') return 'Inactive';
  return '';
}

function assembleClassRegisters(classes, learners, attendanceRows, filters) {
  const weeks = normalizeWeeks(filters.weeks);
  const dayCount = weeks ? weeks * DAY_LABELS.length : 0;
  const rangeValid = isIsoDate(filters.termStart) && isIsoDate(filters.termEnd)
    && filters.termStart <= filters.termEnd;
  const learnersByClass = new Map(classes.map(cls => [cls.id, []]));
  const marksByLearner = new Map();

  for (const learner of learners) {
    const roster = learnersByClass.get(learner.class_id);
    if (roster) roster.push(learner);
  }

  for (const row of attendanceRows) {
    if (!weeks || !rangeValid || normalizeDate(row.date) > filters.termEnd
      || !['present', 'absent', 'sick'].includes(row.status)) continue;
    const index = getDayIndex(row.date, filters.termStart, weeks);
    if (index < 0 || index >= dayCount) continue;
    if (!marksByLearner.has(row.learner_id)) marksByLearner.set(row.learner_id, new Map());
    const mark = row.status === 'present' ? 'P' : (row.status === 'absent' ? 'A' : 'S');
    marksByLearner.get(row.learner_id).set(index, mark);
  }

  return classes.map(cls => {
    const roster = (learnersByClass.get(cls.id) || [])
      .slice()
      .sort((a, b) => String(a.full_name || '').localeCompare(String(b.full_name || ''), 'en'));
    const rows = roster.map(learner => {
      const name = String(learner.full_name || '').trim();
      const admissionNo = String(learner.admission_no || '').trim();
      const missingDetails = !name || !admissionNo;
      const notes = [];
      if (missingDetails) notes.push('Needs correction');
      const createdAt = normalizeDate(learner.created_at);
      const addedDuringTerm = rangeValid && createdAt >= filters.termStart && createdAt <= filters.termEnd;
      const statusNote = displayStatus(learner.status);
      if (statusNote) notes.push(statusNote);
      const savedMarks = marksByLearner.get(learner.id) || new Map();
      return {
        id: learner.id,
        admissionNo,
        name: name || 'Needs correction',
        status: learner.status,
        missingDetails,
        addedDuringTerm,
        note: notes.join(' · '),
        marks: Array.from({ length: dayCount }, (_, index) => savedMarks.get(index) || '')
      };
    });

    const rowCount = Math.max(DEFAULT_ROWS, rows.length);
    const allDays = Array.from({ length: dayCount }, (_, index) => ({
      index,
      week: Math.floor(index / DAY_LABELS.length) + 1,
      label: DAY_LABELS[index % DAY_LABELS.length]
    }));
    const daysWithoutMarks = allDays.filter(day => !rows.some(row => row.marks[day.index]));
    const presentCount = rows.reduce((count, row) => count + row.marks.filter(mark => mark === 'P').length, 0);
    const markedCount = rows.reduce((count, row) => count + row.marks.filter(Boolean).length, 0);

    return {
      ...cls,
      className: cls.name,
      stream: cls.stream || '',
      classTeacherName: cls.class_teacher_name || '',
      term: filters.term || '',
      year: filters.year || '',
      weeks,
      termStart: rangeValid ? filters.termStart : '',
      termEnd: rangeValid ? filters.termEnd : '',
      totalLearners: rows.length,
      schoolDays: dayCount,
      attendancePercentage: markedCount ? Math.round((presentCount / markedCount) * 1000) / 10 : null,
      markedCount,
      learners: rows,
      missingLearners: rows.filter(row => row.missingDetails),
      joiners: rows.filter(row => row.addedDuringTerm),
      leavers: rows.filter(row => ['inactive', 'transferred', 'graduated'].includes(row.status)),
      days: allDays,
      daysWithoutMarks,
      blankRows: Array.from({ length: rowCount - rows.length }, () => ({ blank: true, marks: Array(dayCount).fill('') }))
    };
  });
}

async function loadClassRegisters(filters) {
  const selectedClass = filters.classId && filters.classId !== 'all' ? filters.classId : null;
  const selectedStream = filters.stream && filters.stream !== 'all' ? filters.stream : null;
  const classes = await queryAll(
    `SELECT c.id, c.name, c.grade, c.stream, p.full_name AS class_teacher_name
     FROM classes c
     LEFT JOIN profiles p ON p.id = c.class_teacher_id
     WHERE ($1::uuid IS NULL OR c.id = $1::uuid)
       AND ($2::text IS NULL OR COALESCE(c.stream, '') = $2::text)
     ORDER BY c.grade NULLS LAST, c.name`,
    [selectedClass, selectedStream]
  );
  if (!classes.length) return [];

  const classIds = classes.map(cls => cls.id);
  const learners = await queryAll(
    `SELECT id, class_id, admission_no, full_name, status, created_at
     FROM learners
     WHERE class_id = ANY($1::uuid[])
     ORDER BY class_id, lower(full_name), admission_no`,
    [classIds]
  );
  let attendanceRows = [];
  if (normalizeWeeks(filters.weeks) && isIsoDate(filters.termStart)
    && isIsoDate(filters.termEnd) && filters.termStart <= filters.termEnd) {
    attendanceRows = await queryAll(
      `SELECT rec.learner_id, reg.date, rec.status
       FROM attendance_registers reg
       JOIN attendance_records rec ON rec.register_id = reg.id
       WHERE reg.class_id = ANY($1::uuid[])
         AND reg.date BETWEEN $2::date AND $3::date
       ORDER BY reg.date, rec.learner_id`,
      [classIds, filters.termStart, filters.termEnd]
    );
  }
  return assembleClassRegisters(classes, learners, attendanceRows, filters);
}

function getPrintableRows(register) {
  return register.learners.length
    ? register.learners
    : [{ blank: true, marks: Array(register.days.length).fill('') }];
}

function safeFilenamePart(value, fallback = 'All') {
  const part = String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return part || fallback;
}

function getRegisterFilename(registers, filters, format) {
  const isBulk = registers.length !== 1 || filters.classId === 'all';
  const classPart = isBulk ? 'AllClasses' : safeFilenamePart(registers[0].className, 'Class');
  const streamPart = filters.stream && filters.stream !== 'all'
    ? safeFilenamePart(filters.stream, 'AllStreams')
    : isBulk ? 'AllStreams' : safeFilenamePart(registers[0].stream, 'AllStreams');
  const termPart = filters.term ? `Term${safeFilenamePart(filters.term, 'NA')}` : 'TermNA';
  const yearPart = safeFilenamePart(filters.year, 'YearNA');
  return `MRS_${classPart}_${streamPart}_${termPart}_${yearPart}_AttendanceRegister.${format}`;
}

function formatGeneratedAt(date = new Date()) {
  return new Intl.DateTimeFormat('en-KE', {
    timeZone: 'Africa/Nairobi',
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(date);
}

function addPdfHeader(doc, register) {
  const school = getSchoolIdentity();
  const logoPath = getSchoolCrestFilePath(school);
  const pageWidth = doc.page.width;
  const margin = 22;
  const logoSize = 42;
  const headerY = 18;
  if (logoPath && fs.existsSync(logoPath)) doc.image(logoPath, margin, headerY, { fit: [logoSize, logoSize] });
  const headingX = margin + (logoPath && fs.existsSync(logoPath) ? logoSize + 10 : 0);
  doc.font('Helvetica-Bold').fontSize(17).fillColor('#000000')
    .text(school.name.toLocaleUpperCase('en'), headingX, headerY + 1, {
      width: pageWidth - headingX - margin - 130,
      align: 'center',
      lineBreak: false
    });
  doc.font('Helvetica').fontSize(8.5)
    .text(school.address, headingX, headerY + 22, {
      width: pageWidth - headingX - margin - 130,
      align: 'center',
      lineBreak: false
    });
  doc.font('Helvetica-Bold').fontSize(9.5)
    .text('CLASS ATTENDANCE REGISTER', pageWidth - margin - 128, headerY + 10, {
      width: 128,
      align: 'right',
      lineBreak: false
    });
  const ruleY = headerY + 50;
  doc.save().lineWidth(1.5).strokeColor(`#${BLUE}`).moveTo(margin, ruleY).lineTo(pageWidth - margin, ruleY).stroke().restore();

  const fieldsY = ruleY + 8;
  const firstLine = `CLASS ${register.className}    STREAM ${register.stream || '________'}    TERM ${register.term || '____'}    YEAR ${register.year || '____'}`;
  const secondLine = `CLASS TEACHER ${register.classTeacherName || '________________'}    TOTAL LEARNERS ${register.totalLearners}`;
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#000000')
    .text(firstLine, margin, fieldsY, { width: pageWidth - margin * 2, lineBreak: false });
  doc.font('Helvetica').fontSize(8.5)
    .text(secondLine, margin, fieldsY + 13, { width: pageWidth - margin * 2, lineBreak: false });
}

function drawPdfTableHeader(doc, register, x, y, widths) {
  const headerHeight = 24;
  const dayHeight = 14;
  const totalHeight = headerHeight + dayHeight;
  const tableWidth = widths.no + widths.name + widths.day * register.days.length;
  doc.save().fillColor(`#${BLUE}`).rect(x, y, tableWidth, totalHeight).fill().restore();
  doc.save().lineWidth(0.5).strokeColor('#1A1A1A').rect(x, y, tableWidth, totalHeight).stroke().restore();
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#FFFFFF');
  doc.text('No.', x + 1, y + 9, { width: widths.no - 2, align: 'center', lineBreak: false });
  doc.text('Learner Name', x + widths.no + 2, y + 8, { width: widths.name - 4, align: 'center', lineBreak: false });
  let currentX = x + widths.no + widths.name;
  for (let week = 0; week < register.weeks; week += 1) {
    const weekWidth = widths.day * 5;
    doc.text(`Week ${week + 1}`, currentX, y + 4, { width: weekWidth, align: 'center', lineBreak: false });
    for (let weekday = 0; weekday < 5; weekday += 1) {
      doc.fontSize(7).text(DAY_LABELS[weekday], currentX + (widths.day * weekday), y + headerHeight + 3, {
        width: widths.day,
        align: 'center',
        lineBreak: false
      });
    }
    currentX += weekWidth;
  }

  let xLine = x;
  for (const width of [widths.no, widths.name, ...Array(register.days.length).fill(widths.day)]) {
    xLine += width;
    doc.save().lineWidth(0.35).strokeColor('#333333').moveTo(xLine, y).lineTo(xLine, y + totalHeight).stroke().restore();
  }
  doc.save().lineWidth(0.5).strokeColor('#1A1A1A').moveTo(x + widths.no + widths.name, y + headerHeight)
    .lineTo(x + tableWidth, y + headerHeight).stroke().restore();
  return y + totalHeight;
}

function drawPdfRows(doc, register, rows) {
  const pageWidth = doc.page.width;
  const margin = 22;
  const tableWidth = pageWidth - margin * 2;
  const noWidth = 24;
  const nameWidth = 140;
  const dayWidth = (tableWidth - noWidth - nameWidth) / register.days.length;
  const widths = { no: noWidth, name: nameWidth, day: dayWidth };
  const yStart = 18 + 50 + 8 + 26 + 24;
  const footerY = doc.page.height - 25;
  const rowHeight = 11;
  const summaryY = footerY - 112;
  const tableRowsY = yStart + 14;
  const usableRows = Math.max(1, Math.floor((summaryY - tableRowsY - 7) / rowHeight));
  const pageCount = Math.max(1, Math.ceil(rows.length / usableRows));

  for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
    if (pageIndex > 0) doc.addPage();
    addPdfHeader(doc, register);
    let y = drawPdfTableHeader(doc, register, margin, yStart - 24, widths);
    const pageRows = rows.slice(pageIndex * usableRows, (pageIndex + 1) * usableRows);
    for (const [rowIndex, row] of pageRows.entries()) {
      const rowY = y + rowIndex * rowHeight;
      doc.save().lineWidth(0.35).strokeColor('#666666').rect(margin, rowY, tableWidth, rowHeight).stroke().restore();
      let x = margin;
      doc.save().lineWidth(0.35).strokeColor('#666666')
        .moveTo(x + noWidth, rowY).lineTo(x + noWidth, rowY + rowHeight)
        .moveTo(x + noWidth + nameWidth, rowY).lineTo(x + noWidth + nameWidth, rowY + rowHeight)
        .stroke().restore();
      x += noWidth + nameWidth;
      for (let day = 0; day < register.days.length; day += 1) {
        x += dayWidth;
        doc.save().lineWidth(0.3).strokeColor('#888888').moveTo(x, rowY).lineTo(x, rowY + rowHeight).stroke().restore();
      }
      if (!row.blank) {
        doc.font('Helvetica').fontSize(7.5).fillColor('#111111')
          .text(String(pageIndex * usableRows + rowIndex + 1), margin + 1, rowY + 2, {
            width: noWidth - 2,
            align: 'center',
            lineBreak: false
          });
        const label = row.note ? `${row.name} - ${row.note}` : row.name;
        doc.font(row.missingDetails ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5)
          .text(label, margin + noWidth + 3, rowY + 1, {
            width: nameWidth - 6,
            height: rowHeight - 1,
            ellipsis: true,
            lineBreak: false
          });
        row.marks.forEach((mark, index) => {
          if (mark) {
            doc.font('Helvetica-Bold').fontSize(7.5).text(mark, margin + noWidth + nameWidth + index * dayWidth, rowY + 2, {
              width: dayWidth,
              align: 'center',
              lineBreak: false
            });
          }
        });
      }
    }
    y = y + pageRows.length * rowHeight + 7;
    drawPdfSummaryAndSignatures(doc, register, margin, y, footerY);
  }
}

function drawPdfSummaryAndSignatures(doc, register, margin, startY, footerY) {
  const pageWidth = doc.page.width;
  const width = pageWidth - margin * 2;
  const summaryY = Math.min(startY, footerY - 112);
  doc.save().lineWidth(0.5).strokeColor('#333333').rect(margin, summaryY, width, 28).stroke().restore();
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#111111')
    .text(`TERM SUMMARY    Total learners: ${register.totalLearners}    Total school days: ${register.schoolDays}    Attendance: ${register.attendancePercentage == null ? '________' : `${register.attendancePercentage}%`}`, margin + 6, summaryY + 9, {
      width: width - 12,
      lineBreak: false
    });
  const signatureY = summaryY + 43;
  const gap = 18;
  const signatureWidth = (width - gap * 2) / 3;
  const labels = ['Class Teacher', 'Deputy Head Teacher', 'Head Teacher'];
  labels.forEach((label, index) => {
    const x = margin + index * (signatureWidth + gap);
    doc.save().lineWidth(0.5).strokeColor('#333333')
      .moveTo(x, signatureY + 25).lineTo(x + signatureWidth, signatureY + 25).stroke().restore();
    doc.font('Helvetica').fontSize(7.5).fillColor('#111111')
      .text(`${label}: Name __________________`, x, signatureY, { width: signatureWidth, lineBreak: false })
      .text('Signature ______________  Date __________', x, signatureY + 30, { width: signatureWidth, lineBreak: false });
  });
}

async function generateRegisterPdf(registers, actor) {
  if (!registers.length || registers.some(register => !normalizeWeeks(register.weeks))) {
    throw new Error('Enter the actual term length before generating class registers.');
  }
  const school = getSchoolIdentity();
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margins: { top: 18, right: 22, bottom: 30, left: 22 },
    bufferPages: true,
    autoFirstPage: false,
    compress: true,
    info: { Title: `${school.name} Class Attendance Register`, Author: actor.name }
  });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });
  if (!registers.length) throw new Error('No class registers are available for this selection.');
  for (const register of registers) {
    const rows = getPrintableRows(register);
    doc.addPage();
    drawPdfRows(doc, register, rows);
  }

  const range = doc.bufferedPageRange();
  const generatedAt = formatGeneratedAt();
  for (let index = range.start; index < range.start + range.count; index += 1) {
    doc.switchToPage(index);
    const footer = `Page ${index + 1} of ${range.count}    Generated on ${generatedAt} by ${actor.name}, ${actor.role.replace(/_/g, ' ')}    Official copy: keep in the school office`;
    doc.font('Helvetica').fontSize(6.7).fillColor('#222222')
      .text(footer, 22, doc.page.height - 45, { width: doc.page.width - 44, align: 'center', lineBreak: false });
  }
  doc.end();
  return finished;
}

function docxCell(text, width, options = {}) {
  const children = options.image
    ? [new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({
      data: options.image,
      transformation: { width: 42, height: 42 },
      type: 'png'
    })] })]
    : [new Paragraph({
      alignment: options.align || AlignmentType.LEFT,
      spacing: { before: 0, after: 0 },
      children: [new TextRun({
        text: String(text || ''),
        bold: Boolean(options.bold),
        color: options.color || '111111',
        size: options.size || 18
      })]
    })];
  return new TableCell({
    children,
    width: { size: width, type: WidthType.DXA },
    columnSpan: options.columnSpan,
    verticalMerge: options.verticalMerge,
    shading: options.shading ? { type: ShadingType.CLEAR, fill: options.shading } : undefined,
    margins: { top: options.padding ?? 20, bottom: options.padding ?? 20, left: 25, right: 25 },
    borders: options.noBorders ? {
      top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }
    } : undefined
  });
}

function createDocxHeader(register, logo, school = getSchoolIdentity()) {
  const sideWidth = 2400;
  const centerWidth = DOCX_TABLE_WIDTH - sideWidth * 2;
  const titleRow = new TableRow({
    children: [
      docxCell('', sideWidth, { image: logo, noBorders: true }),
      new TableCell({
        width: { size: centerWidth, type: WidthType.DXA },
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 0, after: 20 },
            children: [new TextRun({ text: school.name.toLocaleUpperCase('en'), bold: true, size: 28 })]
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 0, after: 0 },
            children: [new TextRun({ text: school.address, size: 17 })]
          })
        ],
        margins: { top: 20, bottom: 20, left: 40, right: 40 },
        borders: { top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }, bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }, left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }, right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } }
      }),
      docxCell('CLASS ATTENDANCE REGISTER', sideWidth, { bold: true, size: 18, align: AlignmentType.CENTER, noBorders: true })
    ]
  });
  const headerTable = new Table({
    width: { size: DOCX_TABLE_WIDTH, type: WidthType.DXA },
    columnWidths: [sideWidth, centerWidth, sideWidth],
    rows: [titleRow],
    borders: { insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }, insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } }
  });
  const fields = new Table({
    width: { size: DOCX_TABLE_WIDTH, type: WidthType.DXA },
    columnWidths: [4000, 4000, 4000, 4000],
    rows: [
      new TableRow({ children: [
        docxCell(`CLASS ${register.className}`, 4000, { size: 16, noBorders: true }),
        docxCell(`STREAM ${register.stream || '________'}`, 4000, { size: 16, noBorders: true }),
        docxCell(`TERM ${register.term || '____'}`, 4000, { size: 16, noBorders: true }),
        docxCell(`YEAR ${register.year || '____'}`, 4000, { size: 16, noBorders: true })
      ] }),
      new TableRow({ children: [
        docxCell(`CLASS TEACHER ${register.classTeacherName || '________________'}`, 8000, { size: 16, columnSpan: 2, noBorders: true }),
        docxCell(`TOTAL LEARNERS ${register.totalLearners}`, 8000, { size: 16, columnSpan: 2, noBorders: true })
      ] })
    ],
    borders: { insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }, insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } }
  });
  return new Header({
    children: [
      headerTable,
      new Paragraph({
        text: '',
        spacing: { before: 0, after: 35 },
        border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: BLUE, space: 1 } }
      }),
      fields
    ]
  });
}

function createDocxFooter(actor) {
  const generatedAt = formatGeneratedAt();
  return new Footer({
    children: [new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 0, after: 0 },
      children: [
        new TextRun('Page '),
        new TextRun({ children: [PageNumber.CURRENT] }),
        new TextRun(' of '),
        new TextRun({ children: [PageNumber.TOTAL_PAGES] }),
        new TextRun(`    Generated on ${generatedAt} by ${actor.name}, ${actor.role.replace(/_/g, ' ')}    Official copy: keep in the school office`)
      ]
    })]
  });
}

function createDocxRegisterTable(register) {
  const rows = [];
  const dayWidths = Array(register.days.length).fill(DOCX_DAY_WIDTH);
  const fullTableWidth = DOCX_NO_WIDTH + DOCX_NAME_WIDTH + dayWidths.reduce((sum, width) => sum + width, 0);
  const border = { style: BorderStyle.SINGLE, size: 4, color: '555555' };
  const headerOptions = { bold: true, color: 'FFFFFF', size: 16, align: AlignmentType.CENTER, shading: BLUE, padding: 10 };
  rows.push(new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: [
      docxCell('No.', DOCX_NO_WIDTH, { ...headerOptions, verticalMerge: VerticalMergeType.RESTART }),
      docxCell('Learner Name', DOCX_NAME_WIDTH, { ...headerOptions, verticalMerge: VerticalMergeType.RESTART }),
      ...Array.from({ length: register.weeks }, (_, index) => docxCell(
        `Week ${index + 1}`, DOCX_DAY_WIDTH * 5, { ...headerOptions, columnSpan: 5 }
      ))
    ]
  }));
  rows.push(new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: [
      docxCell('', DOCX_NO_WIDTH, { ...headerOptions, verticalMerge: VerticalMergeType.CONTINUE }),
      docxCell('', DOCX_NAME_WIDTH, { ...headerOptions, verticalMerge: VerticalMergeType.CONTINUE }),
      ...register.days.map(day => docxCell(day.label, DOCX_DAY_WIDTH, headerOptions))
    ]
  }));
  for (const [index, learner] of getPrintableRows(register).entries()) {
    const nameText = learner.blank ? '' : (learner.note ? `${learner.name} - ${learner.note}` : learner.name);
    rows.push(new TableRow({
      cantSplit: true,
      height: { value: 210, rule: 'atLeast' },
      children: [
        docxCell(learner.blank ? '' : String(index + 1), DOCX_NO_WIDTH, { size: 16, align: AlignmentType.CENTER, padding: 5 }),
        docxCell(nameText, DOCX_NAME_WIDTH, { size: 16, padding: 5, bold: Boolean(learner.missingDetails) }),
        ...learner.marks.map(mark => docxCell(mark, DOCX_DAY_WIDTH, { size: 16, align: AlignmentType.CENTER, padding: 2 }))
      ]
    }));
  }
  return new Table({
    width: { size: fullTableWidth, type: WidthType.DXA },
    columnWidths: [DOCX_NO_WIDTH, DOCX_NAME_WIDTH, ...dayWidths],
    rows,
    borders: {
      top: border,
      bottom: border,
      left: border,
      right: border,
      insideHorizontal: border,
      insideVertical: border
    }
  });
}

function createDocxSummary(register) {
  const signatureCell = (label, width) => new TableCell({
    width: { size: width, type: WidthType.DXA },
    children: [
      new Paragraph({ text: `${label}: Name ____________________`, spacing: { before: 0, after: 140 } }),
      new Paragraph({ text: 'Signature __________________  Date __________' })
    ],
    margins: { top: 0, bottom: 0, left: 80, right: 80 },
    borders: {
      top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }
    }
  });
  return [
    new Paragraph({
      spacing: { before: 140, after: 140 },
      children: [new TextRun({
        text: `TERM SUMMARY    Total learners: ${register.totalLearners}    Total school days: ${register.schoolDays}    Attendance: ${register.attendancePercentage == null ? '________' : `${register.attendancePercentage}%`}`,
        bold: true,
        size: 16
      })]
    }),
    new Table({
      width: { size: DOCX_TABLE_WIDTH, type: WidthType.DXA },
      columnWidths: Array(3).fill(Math.floor(DOCX_TABLE_WIDTH / 3)),
      rows: [new TableRow({
        cantSplit: true,
        children: [
          signatureCell('Class Teacher', Math.floor(DOCX_TABLE_WIDTH / 3)),
          signatureCell('Deputy Head Teacher', Math.floor(DOCX_TABLE_WIDTH / 3)),
          signatureCell('Head Teacher', Math.floor(DOCX_TABLE_WIDTH / 3))
        ]
      })],
      borders: { insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }, insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } }
    })
  ];
}

async function generateRegisterDocx(registers, actor) {
  if (!registers.length || registers.some(register => !normalizeWeeks(register.weeks))) {
    throw new Error('Enter the actual term length before generating class registers.');
  }
  const school = getSchoolIdentity();
  const logoPath = getSchoolCrestFilePath(school);
  const logo = logoPath && fs.existsSync(logoPath) ? fs.readFileSync(logoPath) : null;
  const footer = createDocxFooter(actor);
  const sections = registers.map((register, index) => ({
    properties: {
      type: index === 0 ? SectionType.CONTINUOUS : SectionType.NEXT_PAGE,
      page: {
        size: {
          width: DOCX_PAGE_WIDTH,
          height: DOCX_PAGE_HEIGHT,
          orientation: PageOrientation.LANDSCAPE
        },
        margin: { top: 2200, bottom: 700, left: 420, right: 420, header: 250, footer: 300 }
      }
    },
    headers: { default: createDocxHeader(register, logo, school) },
    footers: { default: footer },
    children: [createDocxRegisterTable(register), ...createDocxSummary(register)]
  }));
  if (!sections.length) throw new Error('No class registers are available for this selection.');
  const document = new Document({ sections });
  return Packer.toBuffer(document);
}

async function generateRegisterXlsx(registers) {
  if (!registers.length || registers.some(register => !normalizeWeeks(register.weeks))) {
    throw new Error('Enter the actual term length before generating class registers.');
  }
  if (!registers.length) throw new Error('No class registers are available for this selection.');
  const workbook = new ExcelJS.Workbook();
  const school = getSchoolIdentity();
  for (const register of registers) {
    let sheetName = safeFilenamePart(register.className, 'Class').slice(0, 31);
    if (workbook.getWorksheet(sheetName)) sheetName = `${sheetName.slice(0, 27)}-${workbook.worksheets.length + 1}`;
    const sheet = workbook.addWorksheet(sheetName);
    sheet.addRow([school.name.toLocaleUpperCase('en')]);
    sheet.addRow([school.address]);
    sheet.addRow(['CLASS ATTENDANCE REGISTER']);
    sheet.addRow([
      `CLASS ${register.className}`,
      `STREAM ${register.stream || ''}`,
      `TERM ${register.term}`,
      `YEAR ${register.year}`,
      `CLASS TEACHER ${register.classTeacherName}`,
      `TOTAL LEARNERS ${register.totalLearners}`
    ]);
    sheet.addRow([]);
    sheet.addRow(['No.', 'Learner Name', ...register.days.map(day => `Week ${day.week} ${day.label}`)]);
    const editableRows = [...register.learners, ...register.blankRows];
    for (const [index, learner] of editableRows.entries()) {
      const nameText = learner.blank ? '' : (learner.note ? `${learner.name} - ${learner.note}` : learner.name);
      sheet.addRow([learner.blank ? '' : index + 1, nameText, ...learner.marks]);
    }
    sheet.addRow([]);
    sheet.addRow(['Term Summary']);
    sheet.addRow(['Total learners', register.totalLearners]);
    sheet.addRow(['Total school days', register.schoolDays]);
    sheet.addRow(['Attendance percentage', register.attendancePercentage == null ? '' : `${register.attendancePercentage}%`]);
    sheet.addRow(['Class Teacher', 'Name', 'Signature', 'Date']);
    sheet.addRow(['Deputy Head Teacher', 'Name', 'Signature', 'Date']);
    sheet.addRow(['Head Teacher', 'Name', 'Signature', 'Date']);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

module.exports = {
  DEFAULT_ROWS,
  REGISTER_ACCESS_ROLES,
  assembleClassRegisters,
  getDayIndex,
  getPrintableRows,
  getRegisterFilename,
  isIsoDate,
  loadClassRegisters,
  normalizeWeeks,
  generateRegisterDocx,
  generateRegisterPdf,
  generateRegisterXlsx,
  formatGeneratedAt
};
