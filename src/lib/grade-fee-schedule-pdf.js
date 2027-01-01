'use strict';

const fs = require('node:fs');
const PDFDocument = require('pdfkit');
const { calculateTotals, calculateUniformTotal } = require('./grade-fee-schedule');
const { getSchoolCrestFilePath, getSchoolIdentity } = require('./school-identity');
const BLUE = '#002EA8';
const BLUE_LIGHT = '#EEF3FF';
const TEXT = '#1A1A1A';
const MUTED = '#59647A';
const BORDER = '#CFD9EA';

function amount(value) {
  return `KES ${Number(value || 0).toLocaleString('en-KE')}`;
}

function shortDate(value) {
  if (!value) return 'Not recorded';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not recorded';
  return new Intl.DateTimeFormat('en-KE', {
    timeZone: 'Africa/Nairobi',
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  }).format(date);
}

function drawHeader(doc, schedule, subtitle) {
  const left = 38;
  const school = getSchoolIdentity();
  const logoPath = getSchoolCrestFilePath(school);
  const hasLogo = logoPath && fs.existsSync(logoPath);
  if (hasLogo) doc.image(logoPath, left, 28, { fit: [54, 54] });
  const headingX = left + (hasLogo ? 66 : 0);
  doc.font('Helvetica-Bold').fontSize(16).fillColor(BLUE)
    .text(school.name.toLocaleUpperCase('en'), headingX, 30, { width: doc.page.width - headingX - 38 });
  doc.font('Helvetica').fontSize(8.5).fillColor(MUTED)
    .text(school.address, headingX, 53);
  const contact = [school.email, school.phone, school.motto].filter(Boolean);
  if (contact.length) doc.text(contact.join(' · '), headingX, 66);
  doc.save().lineWidth(1.2).strokeColor(BLUE)
    .moveTo(left, 98).lineTo(doc.page.width - left, 98).stroke().restore();
  doc.font('Helvetica-Bold').fontSize(12).fillColor(TEXT)
    .text(`GRADE ${schedule.grade === 3 ? 'THREE' : schedule.grade} FEE STRUCTURE - ${schedule.year}`, left, 110);
  if (subtitle) {
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(subtitle, left, 127);
  }
}

function drawFooter(doc, schedule) {
  const y = doc.page.height - 28;
  doc.save().lineWidth(0.5).strokeColor(BORDER)
    .moveTo(38, y - 6).lineTo(doc.page.width - 38, y - 6).stroke().restore();
  doc.font('Helvetica').fontSize(7.5).fillColor(MUTED)
    .text(`${getSchoolIdentity().name} | Grade ${schedule.grade} | ${schedule.year} | Version ${schedule.version} | Updated ${shortDate(schedule.updated_at)}`,
      38, y, { width: doc.page.width - 76, align: 'center', lineBreak: false });
}

function drawTableHeader(doc, x, y, widths, labels, rowHeight = 23) {
  const totalWidth = widths.reduce((sum, width) => sum + width, 0);
  doc.save().rect(x, y, totalWidth, rowHeight).fill(BLUE).restore();
  let cellX = x;
  labels.forEach((label, index) => {
    doc.font('Helvetica-Bold').fontSize(7.6).fillColor('#FFFFFF')
      .text(label, cellX + 5, y + 7, { width: widths[index] - 10, lineBreak: false, ellipsis: true });
    cellX += widths[index];
  });
  return y + rowHeight;
}

function drawTableRow(doc, x, y, widths, values, rowHeight = 22, emphasis = false) {
  const totalWidth = widths.reduce((sum, width) => sum + width, 0);
  doc.save()
    .rect(x, y, totalWidth, rowHeight)
    .fillAndStroke(emphasis ? BLUE_LIGHT : '#FFFFFF', BORDER)
    .restore();
  let cellX = x;
  values.forEach((value, index) => {
    doc.font(emphasis ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.8).fillColor(TEXT)
      .text(String(value ?? ''), cellX + 5, y + 6, {
        width: widths[index] - 10,
        lineBreak: false,
        ellipsis: true,
        align: index > 1 ? 'right' : 'left'
      });
    cellX += widths[index];
  });
  return y + rowHeight;
}

function drawSectionTitle(doc, title, x, y) {
  doc.font('Helvetica-Bold').fontSize(9).fillColor(BLUE).text(title, x, y);
  return y + 17;
}

function createPdf(schedule) {
  const school = getSchoolIdentity();

  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    info: {
      Title: `Grade ${schedule.grade} Fee Structure ${schedule.year}`,
      Author: school.name
    }
  });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const result = new Promise((resolve, reject) => {
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });

  const left = 40;
  drawHeader(doc, schedule, 'All amounts are in Kenya Shillings (KES).');
  let y = 151;
  const feeWidths = [180, 77, 84, 84, 84];
  y = drawTableHeader(doc, left, y, feeWidths, ['Item', 'Condition', 'Term 1', 'Term 2', 'Term 3']);
  for (const item of schedule.fee_items) {
    y = drawTableRow(doc, left, y, feeWidths, [
      item.label,
      item.condition,
      amount(item.term1),
      amount(item.term2),
      amount(item.term3)
    ]);
  }
  const totals = calculateTotals(schedule.fee_items);
  y = drawTableRow(doc, left, y, feeWidths, [
    'TOTAL AMOUNT',
    '',
    amount(totals.termTotals[0]),
    amount(totals.termTotals[1]),
    amount(totals.termTotals[2])
  ], 25, true);
  doc.save().roundedRect(left, y + 18, 515, 44, 5).fillAndStroke(BLUE_LIGHT, BORDER).restore();
  doc.font('Helvetica-Bold').fontSize(9).fillColor(BLUE)
    .text('TOTAL FOR THE YEAR', left + 14, y + 33);
  doc.font('Helvetica-Bold').fontSize(14).fillColor(BLUE)
    .text(amount(totals.yearTotal), left + 310, y + 30, { width: 185, align: 'right' });
  drawFooter(doc, schedule);

  doc.addPage({ size: 'A4', margin: 0 });
  drawHeader(doc, schedule, 'Uniform, new-learner charges, optional items and payment information.');
  const pageBottom = () => doc.page.height - 55;
  const addPortraitPage = subtitle => {
    drawFooter(doc, schedule);
    doc.addPage({ size: 'A4', margin: 0 });
    drawHeader(doc, schedule, subtitle);
    y = 151;
  };
  const drawPortraitSection = (title, widths, labels, rows, formatRow) => {
    if (y + 22 > pageBottom()) addPortraitPage(`${title} (continued)`);
    y = drawSectionTitle(doc, title, left, y);
    y = drawTableHeader(doc, left, y, widths, labels, 21);
    for (const row of rows) {
      if (y + 21 > pageBottom()) {
        addPortraitPage(`${title} (continued)`);
        y = drawSectionTitle(doc, title, left, y);
        y = drawTableHeader(doc, left, y, widths, labels, 21);
      }
      y = drawTableRow(doc, left, y, widths, formatRow(row), 21);
    }
    y += 14;
  };

  y = 151;
  drawPortraitSection(
    'UNIFORM',
    [385, 130],
    ['Item', 'Price per item'],
    schedule.uniform_items,
    item => [item.label, amount(item.amount)]
  );
  const uniformTotal = calculateUniformTotal(schedule.uniform_items);
  if (y + 25 > pageBottom()) addPortraitPage('UNIFORM (continued)');
  y = drawTableRow(doc, left, y, [385, 130], ['TOTAL AMOUNT', amount(uniformTotal)], 24, true);
  y += 14;
  drawPortraitSection(
    'OTHER PAYMENT FOR NEW-COMERS',
    [385, 130],
    ['Item', 'Amount'],
    schedule.new_learner_fees,
    item => [item.label, amount(item.amount)]
  );
  drawPortraitSection(
    'OPTIONAL ITEM',
    [385, 130],
    ['Item', 'Amount / frequency'],
    schedule.optional_items,
    item => [item.label, `${amount(item.amount)} ${item.frequency}`]
  );
  if (y + 76 > pageBottom()) addPortraitPage('PAYMENT INFORMATION (continued)');
  y = drawSectionTitle(doc, 'PAYMENT INFORMATION', left, y);
  const paymentWidths = [145, 180, 190];
  y = drawTableHeader(doc, left, y, paymentWidths, ['Paybill', 'Account', 'Status'], 21);
  for (const payment of schedule.payment_methods) {
    if (y + 21 > pageBottom()) {
      addPortraitPage('PAYMENT INFORMATION (continued)');
      y = drawSectionTitle(doc, 'PAYMENT INFORMATION', left, y);
      y = drawTableHeader(doc, left, y, paymentWidths, ['Paybill', 'Account', 'Status'], 21);
    }
    y = drawTableRow(doc, left, y, paymentWidths, [
      payment.paybill,
      payment.account,
      payment.active ? 'Current' : 'Inactive'
    ], 21);
  }
  doc.font('Helvetica-Bold').fontSize(8).fillColor(TEXT)
    .text(`${schedule.payment_note} ${schedule.payment_phone}`, left, y + 10, {
      width: 515,
      lineGap: 2
    });
  drawFooter(doc, schedule);

  doc.addPage({ size: 'A4', layout: 'landscape', margin: 0 });
  const requirementPageBottom = () => doc.page.height - 36;
  let reqY;
  const addRequirementsPage = subtitle => {
    drawFooter(doc, schedule);
    doc.addPage({ size: 'A4', layout: 'landscape', margin: 0 });
    drawHeader(doc, schedule, subtitle);
    reqY = 145;
  };
  const drawRequirementGroup = (category, rows) => {
    if (reqY + 15 > requirementPageBottom()) addRequirementsPage('REQUIREMENTS CHECKLIST (continued)');
    const tableWidth = 762;
    doc.save().rect(left, reqY, tableWidth, 14).fill(BLUE_LIGHT).restore();
    doc.font('Helvetica-Bold').fontSize(7.8).fillColor(BLUE)
      .text(category.toUpperCase(), left + 5, reqY + 3, { width: tableWidth - 10 });
    reqY += 14;
    for (const item of rows) {
      if (reqY + 12 > requirementPageBottom()) {
        addRequirementsPage('REQUIREMENTS CHECKLIST (continued)');
        doc.save().rect(left, reqY, tableWidth, 14).fill(BLUE_LIGHT).restore();
        doc.font('Helvetica-Bold').fontSize(7.8).fillColor(BLUE)
          .text(category.toUpperCase(), left + 5, reqY + 3, { width: tableWidth - 10 });
        reqY += 14;
      }
      doc.save().rect(left, reqY, tableWidth, 12).fillAndStroke('#FFFFFF', BORDER).restore();
      doc.save().rect(left + 5, reqY + 3, 6, 6).lineWidth(0.6).strokeColor(MUTED).stroke().restore();
      const fields = [
        [left + 20, 166, item.item],
        [left + 186, 168, item.specification],
        [left + 354, 114, item.publisher],
        [left + 468, 49, item.quantity],
        [left + 517, 52, item.unit],
        [left + 569, 66, item.term],
        [left + 635, 122, item.required ? 'Required' : 'Optional']
      ];
      for (const [x, width, value] of fields) {
        doc.font('Helvetica').fontSize(7.2).fillColor(TEXT)
          .text(String(value || ''), x + 3, reqY + 3, {
            width: width - 6,
            lineBreak: false,
            ellipsis: true
          });
      }
      reqY += 12;
    }
  };

  drawHeader(doc, schedule, 'Tick each item when it has been obtained.');
  reqY = 145;
  const requirementCategories = [...new Set(schedule.requirements.map(item => item.category))];
  for (const category of requirementCategories) {
    drawRequirementGroup(category, schedule.requirements.filter(item => item.category === category));
  }
  drawFooter(doc, schedule);
  doc.end();
  return result;
}

module.exports = { createPdf };
