const fs = require('node:fs');
const path = require('node:path');
const PDFDocument = require('pdfkit');

const LOGO_PATH = path.join(__dirname, '..', '..', 'public', 'img', 'logo.png');
const ROYAL_BLUE = '#002EA8';
const MUTED = '#46506A';
const TEXT = '#1A1A1A';
const SURFACE = '#F4F7FC';
const BORDER = '#CFD9EA';

function formatDate(value) {
  if (!value) return 'Not recorded';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('en-KE', {
    timeZone: 'Africa/Nairobi',
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  }).format(date);
}

function formatAmount(value) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount)) throw new Error('Receipt amount must be a valid number.');
  return `KES ${amount.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatFeeSection(value) {
  return String(value || 'Tuition')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, letter => letter.toUpperCase());
}

function drawCard(doc, x, y, width, height) {
  doc.save().roundedRect(x, y, width, height, 6).fillAndStroke(SURFACE, BORDER).restore();
}

function writeField(doc, label, value, x, y, width) {
  doc.font('Helvetica-Bold').fontSize(8).fillColor(MUTED).text(label.toUpperCase(), x, y, { width });
  doc.font('Helvetica').fontSize(10).fillColor(TEXT).text(String(value || 'Not recorded'), x, y + 12, { width });
}

function generateReceiptPdf(receipt, totals) {
  if (!fs.existsSync(LOGO_PATH)) throw new Error('The Mary Royal School logo asset is missing.');

  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    info: {
      Title: `Fee Receipt ${receipt.receipt_no}`,
      Author: 'Mary Royal School'
    }
  });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));

  const finished = new Promise((resolve, reject) => {
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });

  const left = 42;
  const right = doc.page.width - left;
  const contentWidth = right - left;
  const receiptBoxWidth = 156;
  const receiptBoxX = right - receiptBoxWidth;

  doc.image(LOGO_PATH, left, 38, { fit: [58, 58] });
  doc.font('Helvetica-Bold').fontSize(18).fillColor(ROYAL_BLUE)
    .text('MARY ROYAL SCHOOL', left + 70, 38, { width: 270 });
  doc.font('Helvetica-Oblique').fontSize(9).fillColor(ROYAL_BLUE)
    .text('"Hard Works Pays"', left + 70, 61);
  doc.font('Helvetica').fontSize(8.5).fillColor(MUTED)
    .text('P.O. Box 2445, Obunga, Kisumu, Kenya', left + 70, 78);
  doc.text('Tel: 0718216374  |  maryroyalschool@gmail.com', left + 70, 91);

  drawCard(doc, receiptBoxX, 34, receiptBoxWidth, 78);
  doc.font('Helvetica-Bold').fontSize(8).fillColor(MUTED)
    .text('OFFICIAL FEE RECEIPT', receiptBoxX + 8, 44, { width: receiptBoxWidth - 16, align: 'center' });
  doc.font('Helvetica-Bold').fontSize(13).fillColor(ROYAL_BLUE)
    .text(receipt.receipt_no, receiptBoxX + 8, 59, { width: receiptBoxWidth - 16, align: 'center' });
  doc.font('Helvetica').fontSize(8.5).fillColor(TEXT)
    .text(`Issued: ${formatDate(receipt.receipt_date)}`, receiptBoxX + 8, 83, {
      width: receiptBoxWidth - 16,
      align: 'center'
    });

  doc.save().lineWidth(1.4).strokeColor(ROYAL_BLUE)
    .moveTo(left, 126).lineTo(right, 126).stroke().restore();
  doc.font('Helvetica-Bold').fontSize(12).fillColor(ROYAL_BLUE)
    .text('PAYMENT RECEIPT', left, 140);
  doc.font('Helvetica').fontSize(9).fillColor(MUTED)
    .text('Official confirmation of the school fee payment recorded below.', left, 157);

  const gap = 16;
  const columnWidth = (contentWidth - gap) / 2;
  const leftX = left;
  const rightX = left + columnWidth + gap;
  const cardsY = 178;
  const cardsHeight = 178;
  drawCard(doc, leftX, cardsY, columnWidth, cardsHeight);
  drawCard(doc, rightX, cardsY, columnWidth, cardsHeight);
  doc.font('Helvetica-Bold').fontSize(9).fillColor(ROYAL_BLUE)
    .text('LEARNER DETAILS', leftX + 14, cardsY + 13);
  doc.font('Helvetica-Bold').fontSize(9).fillColor(ROYAL_BLUE)
    .text('PAYMENT DETAILS', rightX + 14, cardsY + 13);

  writeField(doc, 'Learner name', receipt.learner_name, leftX + 14, cardsY + 36, columnWidth - 28);
  writeField(doc, 'Admission number', receipt.admission_no, leftX + 14, cardsY + 78, columnWidth - 28);
  writeField(doc, 'Class', receipt.class_name, leftX + 14, cardsY + 120, columnWidth - 28);

  writeField(doc, 'Payment date', formatDate(receipt.payment_date), rightX + 14, cardsY + 32, columnWidth - 28);
  writeField(doc, 'Payment method', receipt.method, rightX + 14, cardsY + 61, columnWidth - 28);
  writeField(doc, 'Fee category', formatFeeSection(receipt.fee_section), rightX + 14, cardsY + 90, columnWidth - 28);
  writeField(doc, 'Reference', receipt.reference, rightX + 14, cardsY + 119, columnWidth - 28);
  writeField(doc, 'Received by', receipt.received_by_name || 'Accounts Office', rightX + 14, cardsY + 148, columnWidth - 28);

  const rawYear = new Date(receipt.payment_date).getFullYear();
  const payYear = totals.payYear || (Number.isFinite(rawYear) ? rawYear : 'Not specified');
  const tableY = 378;
  const tableHeaderHeight = 25;
  const tableRowHeight = 54;
  const descriptionWidth = contentWidth * 0.53;
  const methodWidth = contentWidth * 0.22;
  const amountWidth = contentWidth - descriptionWidth - methodWidth;
  doc.font('Helvetica-Bold').fontSize(9).fillColor(ROYAL_BLUE)
    .text('PAYMENT SUMMARY', left, tableY - 18);
  doc.save().fillColor(ROYAL_BLUE).rect(left, tableY, contentWidth, tableHeaderHeight).fill().restore();
  doc.font('Helvetica-Bold').fontSize(8).fillColor('#FFFFFF')
    .text('DESCRIPTION', left + 10, tableY + 8, { width: descriptionWidth - 20 });
  doc.text('METHOD', left + descriptionWidth, tableY + 8, { width: methodWidth, align: 'center' });
  doc.text('AMOUNT (KES)', left + descriptionWidth + methodWidth + 4, tableY + 8, {
    width: amountWidth - 14,
    align: 'right'
  });

  const rowY = tableY + tableHeaderHeight;
  doc.save().fillColor('#FFFFFF').rect(left, rowY, contentWidth, tableRowHeight).fill()
    .lineWidth(0.7).strokeColor(BORDER).rect(left, rowY, contentWidth, tableRowHeight).stroke().restore();
  doc.font('Helvetica-Bold').fontSize(10).fillColor(TEXT)
    .text(`School fee payment - Academic Year ${payYear}`, left + 10, rowY + 11, {
      width: descriptionWidth - 20
    });
  doc.font('Helvetica').fontSize(8.5).fillColor(MUTED)
    .text(`Category: ${formatFeeSection(receipt.fee_section)}`, left + 10, rowY + 29, {
      width: descriptionWidth - 20
    });
  doc.font('Helvetica').fontSize(9.5).fillColor(TEXT)
    .text(String(receipt.method || 'Not recorded'), left + descriptionWidth, rowY + 18, {
      width: methodWidth,
      align: 'center'
    });
  doc.font('Helvetica-Bold').fontSize(11).fillColor(ROYAL_BLUE)
    .text(formatAmount(receipt.amount), left + descriptionWidth + methodWidth + 4, rowY + 17, {
      width: amountWidth - 14,
      align: 'right'
    });

  const amountY = 475;
  doc.save().roundedRect(left, amountY, contentWidth, 54, 6).fillAndStroke('#E8EEFB', BORDER).restore();
  doc.font('Helvetica-Bold').fontSize(9).fillColor(MUTED)
    .text('TOTAL AMOUNT RECEIVED', left + 14, amountY + 20);
  doc.font('Helvetica-Bold').fontSize(18).fillColor(ROYAL_BLUE)
    .text(formatAmount(receipt.amount), left + 14, amountY + 17, {
      width: contentWidth - 28,
      align: 'right'
    });

  const summaryY = 553;
  doc.font('Helvetica-Bold').fontSize(10).fillColor(TEXT).text(`Account summary - ${payYear}`, left, summaryY);
  const summaryRows = [
    [`Expected school fees (${payYear})`, formatAmount(totals.totalFee)],
    ['Total paid to date', formatAmount(totals.totalPaid)],
    ['Balance due', formatAmount(totals.balanceRemaining)]
  ];
  summaryRows.forEach(([label, value], index) => {
    const y = summaryY + 23 + index * 25;
    doc.font(index === 2 ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor(TEXT)
      .text(label, left, y, { width: contentWidth / 2 });
    doc.font(index === 2 ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor(TEXT)
      .text(value, left + contentWidth / 2, y, { width: contentWidth / 2, align: 'right' });
    if (index < summaryRows.length - 1) {
      doc.save().lineWidth(0.35).strokeColor(BORDER)
        .moveTo(left, y + 18).lineTo(right, y + 18).stroke().restore();
    }
  });

  const issuedY = 660;
  doc.save().lineWidth(0.7).strokeColor(BORDER)
    .moveTo(left, issuedY).lineTo(right, issuedY).stroke().restore();
  doc.font('Helvetica-Bold').fontSize(8).fillColor(MUTED)
    .text('RECEIVED WITH THANKS BY', left, issuedY + 12);
  doc.font('Helvetica-Bold').fontSize(10).fillColor(TEXT)
    .text(receipt.received_by_name || 'Accounts Office', left, issuedY + 27);
  doc.font('Helvetica').fontSize(8).fillColor(MUTED)
    .text('Mary Royal School Accounts Office', left, issuedY + 42);
  doc.font('Helvetica-Bold').fontSize(9).fillColor(ROYAL_BLUE)
    .text('Thank you for your payment.', left + contentWidth / 2, issuedY + 27, {
      width: contentWidth / 2,
      align: 'center'
    });
  doc.font('Helvetica').fontSize(8).fillColor(MUTED)
    .text('Keep this receipt for your records.', left + contentWidth / 2, issuedY + 42, {
      width: contentWidth / 2,
      align: 'center'
    });

  const footerY = doc.page.height - 48;
  doc.save().lineWidth(0.7).strokeColor(BORDER)
    .moveTo(left, footerY).lineTo(right, footerY).stroke().restore();
  doc.font('Helvetica').fontSize(7.5).fillColor(MUTED)
    .text('Official computerized receipt from Mary Royal School Management System.', left, footerY + 9, {
      width: contentWidth,
      align: 'center'
    });

  doc.end();
  return finished;
}

module.exports = { generateReceiptPdf };
