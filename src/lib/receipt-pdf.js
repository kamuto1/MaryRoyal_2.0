'use strict';

const fs = require('node:fs');
const PDFDocument = require('pdfkit');
const { getSchoolCrestFilePath, getSchoolIdentity } = require('./school-identity');
const money = value => `KES ${Number(value || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = value => {
  if (!value) return '—';
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : new Intl.DateTimeFormat('en-KE', { timeZone: 'Africa/Nairobi', day: '2-digit', month: 'short', year: 'numeric' }).format(parsed);
};
const titleCase = value => String(value || '—').toLocaleLowerCase('en').replace(/(^|[\s'-])\p{L}/gu, letter => letter.toLocaleUpperCase('en'));
const generatedTimestamp = value => new Intl.DateTimeFormat('en-KE', {
  day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  timeZone: 'Africa/Nairobi'
}).format(value instanceof Date ? value : new Date(value));

function generateReceiptPdf(receipt, details = {}) {
  const school = details.schoolIdentity || getSchoolIdentity();
  const logoPath = details.logoPath || getSchoolCrestFilePath(school);
  const doc = new PDFDocument({ size: 'A4', margin: 38, info: { Title: `${school.name} receipt ${receipt.receipt_no}`, Author: school.name } });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });
  const left = 38; const width = 519; const blue = '#1649B8'; const dark = '#17243C'; const muted = '#5B6B84';
  const hasLogo = logoPath && fs.existsSync(logoPath);
  if (hasLogo) doc.image(logoPath, left, 32, { fit: [58, 58] });
  const headingX = left + (hasLogo ? 70 : 0);
  doc.fillColor(blue).font('Helvetica-Bold').fontSize(16).text(school.name.toLocaleUpperCase('en'), headingX, 38, { width: width - (hasLogo ? 70 : 0) });
  doc.fillColor(muted).font('Helvetica').fontSize(8.5).text(school.address, headingX, 61);
  const identityLine = [school.phone, school.email, school.motto].filter(Boolean).join(' · ');
  if (identityLine) doc.text(identityLine, headingX, 75);
  doc.moveTo(left, 101).lineTo(left + width, 101).strokeColor(blue).lineWidth(1.5).stroke();

  doc.roundedRect(left, 116, width, 67, 8).fill('#EEF4FF');
  doc.fillColor(blue).font('Helvetica-Bold').fontSize(9).text('OFFICIAL RECEIPT', left + 14, 130);
  doc.fillColor(dark).font('Helvetica-Bold').fontSize(16).text(receipt.receipt_no || 'Receipt', left + 14, 145);
  doc.fillColor('#187344').font('Helvetica-Bold').fontSize(8).text('ISSUED & PAID', left + width - 100, 134, { width: 88, align: 'right' });
  doc.fillColor(muted).font('Helvetica').fontSize(8.5).text(date(receipt.payment_date), left + width - 150, 151, { width: 132, align: 'right' });

  doc.fillColor(muted).font('Helvetica-Bold').fontSize(8).text('AMOUNT RECEIVED', left, 202);
  doc.fillColor(blue).font('Helvetica-Bold').fontSize(25).text(money(receipt.amount), left, 216);

  const detailFields = [
    ['LEARNER', titleCase(receipt.learner_name)], ['ADMISSION / CLASS', [receipt.admission_no, receipt.class_name].filter(Boolean).join(' · ') || '—'],
    ['ACADEMIC TERM', `Term ${details.term || '—'} · ${details.invoiceYear || details.payYear || '—'}`], ['DATE RECEIVED', date(receipt.payment_date)],
    ['PAYMENT METHOD', String(receipt.method || '—').toUpperCase()], ['RECEIVED BY', receipt.received_by_name || 'Accounts Office'],
    ['PAYER', receipt.payer_name || 'Parent / guardian'], ['PAYMENT STATUS', 'CONFIRMED & CLEARED']
  ];
  let y = 259;
  for (let i = 0; i < detailFields.length; i += 2) {
    for (let col = 0; col < 2; col += 1) {
      const [label, value] = detailFields[i + col]; const x = left + col * 263;
      doc.fillColor(muted).font('Helvetica-Bold').fontSize(7).text(label, x, y, { width: 250 });
      doc.fillColor(dark).font('Helvetica').fontSize(9).text(String(value || '—'), x, y + 12, { width: 250, ellipsis: true });
    }
    y += 32;
  }

  y += 4;
  const allocationItems = Array.isArray(details.paymentAllocationItems) && details.paymentAllocationItems.length
    ? details.paymentAllocationItems
    : [{ section: receipt.fee_section || 'School fees', amount: receipt.amount }];
  doc.fillColor(blue).font('Helvetica-Bold').fontSize(9).text('PAYMENT ALLOCATION', left, y);
  y += 14;
  const allocationSummary = allocationItems.map(item => `${item.section}: ${money(item.amount)}`).join(' · ');
  doc.fillColor(dark).font('Helvetica').fontSize(8).text(allocationSummary, left, y, { width });
  y += doc.heightOfString(allocationSummary, { width, font: 'Helvetica', fontSize: 8 }) + 8;
  doc.fillColor(blue).font('Helvetica-Bold').fontSize(10).text('TERM FEE SCHEDULE', left, y);
  y += 19;
  doc.roundedRect(left, y, width, 22, 4).fill('#E8F0FF');
  doc.fillColor(blue).font('Helvetica-Bold').fontSize(7.5).text('DESCRIPTION', left + 10, y + 7);
  doc.text('CATEGORY', left + 300, y + 7);
  doc.text('AMOUNT', left + 420, y + 7, { width: 88, align: 'right' });
  y += 22;
  const items = Array.isArray(details.feeItems) && details.feeItems.length ? details.feeItems : [{ description: receipt.fee_section || 'School fees', category: 'Payment', amount: receipt.amount }];
  for (const item of items.slice(0, 8)) {
    doc.moveTo(left, y + 22).lineTo(left + width, y + 22).strokeColor('#E1E7F0').lineWidth(.5).stroke();
    doc.fillColor(dark).font('Helvetica').fontSize(8).text(String(item.description || 'School fees'), left + 10, y + 7, { width: 280, ellipsis: true });
    doc.fillColor(muted).font('Helvetica').fontSize(7.5).text(String(item.category || 'School fees'), left + 300, y + 7, { width: 112, ellipsis: true });
    doc.fillColor(dark).font('Helvetica').fontSize(8).text(money(item.amount), left + 412, y + 7, { width: 96, align: 'right' });
    y += 21;
  }
  y += 9;
  const totals = [
    ['Total invoice', details.totalFee], ['Amount paid on this receipt', receipt.amount], ['Remaining term balance', details.balanceRemaining]
  ];
  for (const [label, amount] of totals) {
    doc.fillColor(label === 'Remaining term balance' && Number(amount) > 0 ? '#A92828' : dark).font(label === 'Remaining term balance' ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).text(label, left + 270, y, { width: 150 });
    doc.fillColor(label === 'Remaining term balance' && Number(amount) > 0 ? '#A92828' : blue).font('Helvetica-Bold').fontSize(8.5).text(money(amount), left + 420, y, { width: 90, align: 'right' });
    y += 17;
  }
  y += 7;
  doc.fillColor(muted).font('Helvetica').fontSize(7.5).text(`Receipt reference: ${receipt.reference || receipt.receipt_no}`, left, y, { width });
  y += 17;
  const notice = `NOTICE: Fees once paid are non-refundable and non-transferable. Retain this receipt as proof of payment. Payment must be made through official ${school.name} channels.`;
  doc.fillColor(muted).font('Helvetica').fontSize(7).text(notice, left, y, { width });
  y += doc.heightOfString(notice, { width, font: 'Helvetica', fontSize: 7 }) + 20;
  doc.moveTo(left, y).lineTo(left + 205, y).strokeColor('#8391A7').stroke();
  doc.moveTo(left + 314, y).lineTo(left + width, y).strokeColor('#8391A7').stroke();
  doc.fillColor(muted).font('Helvetica').fontSize(7).text('Bursar / Accountant', left, y + 5, { width: 205, align: 'center' });
  doc.text('Head Teacher / Director', left + 314, y + 5, { width: 205, align: 'center' });
  doc.moveTo(left, 765).lineTo(left + width, 765).strokeColor('#D7DFEC').stroke();
  doc.fillColor(muted).font('Helvetica').fontSize(7).text(`${school.name} · Official Finance Document · Generated ${generatedTimestamp(details.generatedAt || new Date())} EAT`, left, 774, { width, align: 'center' });
  doc.end();
  return finished;
}

module.exports = { generateReceiptPdf };
