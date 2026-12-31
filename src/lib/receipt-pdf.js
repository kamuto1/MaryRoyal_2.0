const fs = require('node:fs');
const path = require('node:path');
const PDFDocument = require('pdfkit');

const LOGO_PATH = path.join(__dirname, '..', '..', 'public', 'img', 'logo.png');
const money = value => `KES ${Number(value || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = value => {
  if (!value) return 'Not recorded';
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : new Intl.DateTimeFormat('en-KE', { timeZone: 'Africa/Nairobi', day: '2-digit', month: 'short', year: 'numeric' }).format(parsed);
};

function generateReceiptPdf(receipt) {
  const doc = new PDFDocument({ size: [420, 595], margin: 30, info: { Title: `Fee Receipt ${receipt.receipt_no}`, Author: 'Mary Royal School' } });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });

  if (fs.existsSync(LOGO_PATH)) doc.image(LOGO_PATH, 30, 30, { fit: [46, 46] });
  doc.fillColor('#123B91').font('Helvetica-Bold').fontSize(15).text('MARY ROYAL SCHOOL', 88, 34);
  doc.fillColor('#5D6B82').font('Helvetica').fontSize(8).text('P.O. Box 7774 · 40100 Kisumu · Kenya', 88, 55);
  doc.text('OFFICIAL FEE RECEIPT', 30, 96);
  doc.fillColor('#123B91').font('Helvetica-Bold').fontSize(17).text(receipt.receipt_no || 'Receipt', 30, 112);
  doc.fillColor('#5D6B82').font('Helvetica').fontSize(8).text(`Issued ${date(receipt.receipt_date)}`, 30, 136);

  doc.roundedRect(30, 160, 360, 72, 9).fill('#EEF3FF');
  doc.fillColor('#475467').font('Helvetica').fontSize(8).text('AMOUNT RECEIVED', 46, 176);
  doc.fillColor('#123B91').font('Helvetica-Bold').fontSize(22).text(money(receipt.amount), 46, 192);

  const fields = [
    ['Learner', receipt.learner_name],
    ['Admission / class', [receipt.admission_no, receipt.class_name].filter(Boolean).join(' · ')],
    ['Payer', receipt.payer_name || 'Parent / guardian'],
    ['Payment time', `${date(receipt.payment_date)}${receipt.recorded_at ? ` · ${date(receipt.recorded_at)}` : ''}`],
    ['Method / reference', [receipt.method, receipt.reference].filter(Boolean).join(' · ')],
    ['Received by', receipt.received_by_name || 'Accounts Office']
  ];
  let y = 254;
  for (const [label, value] of fields) {
    doc.fillColor('#5D6B82').font('Helvetica-Bold').fontSize(7).text(label.toUpperCase(), 30, y);
    doc.fillColor('#172033').font('Helvetica').fontSize(9).text(String(value || '—'), 30, y + 11, { width: 360, ellipsis: true });
    y += 42;
  }
  doc.moveTo(30, 530).lineTo(390, 530).strokeColor('#DCE3EF').stroke();
  doc.fillColor('#5D6B82').font('Helvetica').fontSize(7.5).text('Thank you for your payment. Keep this receipt for your records.', 30, 540, { width: 360, align: 'center' });
  doc.end();
  return finished;
}

module.exports = { generateReceiptPdf };
