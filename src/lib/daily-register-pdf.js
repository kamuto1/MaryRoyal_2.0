'use strict';

const PDFDocument = require('pdfkit');
const { getSchoolIdentity } = require('./school-identity');

function createDailyRegisterPdf(data, schoolName = getSchoolIdentity().name, schoolIdentity = getSchoolIdentity()) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 36, info: { Title: `Daily Attendance Register ${data.date}`, Author: schoolName } });
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.once('error', reject);
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    const blue = '#1748C8';
    doc.fillColor(blue).font('Helvetica-Bold').fontSize(17).text(String(schoolName).toUpperCase(), 36, 35);
    doc.fillColor('#18243A').fontSize(12).text('DAILY ATTENDANCE REGISTER', 36, 60);
    const addressLine = [schoolIdentity.address, schoolIdentity.phone].filter(Boolean).join(' · ');
    if (addressLine) doc.fillColor('#596B85').font('Helvetica').fontSize(8).text(addressLine, 36, 78, { width: 523, ellipsis: true });
    doc.fillColor('#596B85').font('Helvetica').fontSize(9).text(`Date: ${data.date} · Learners: ${data.totalLearners} · Present: ${data.totalPresent} · Absent: ${data.totalAbsent} · Not recorded: ${data.totalNotRecorded}`, 36, addressLine ? 92 : 80, { width: 523 });
    doc.moveTo(36, 100).lineTo(559, 100).strokeColor(blue).lineWidth(2).stroke();
    if (data.summaryOnly) {
      const summary = (data.classes || []).map(group => {
        const counts = { present: 0, absent: 0, sick: 0, unmarked: 0 };
        for (const learner of group.learners || []) {
          const status = String(learner.status || '').toLowerCase();
          if (status === 'present') counts.present += 1;
          else if (status === 'absent') counts.absent += 1;
          else if (status === 'sick') counts.sick += 1;
          else counts.unmarked += 1;
        }
        return { name: group.class_name, total: (group.learners || []).length, ...counts };
      });
      const columns = [36, 220, 292, 364, 436, 500];
      doc.roundedRect(36, 116, 523, 24, 4).fill('#EAF1FF');
      doc.fillColor(blue).font('Helvetica-Bold').fontSize(8);
      ['CLASS', 'LEARNERS', 'PRESENT', 'ABSENT', 'SICK', 'UNMARKED'].forEach((label, index) => doc.text(label, columns[index] + 8, 124, { width: index ? 58 : 168 }));
      let y = 148;
      for (const row of summary.slice(0, 22)) {
        doc.moveTo(36, y + 18).lineTo(559, y + 18).strokeColor('#D8E1F0').lineWidth(.5).stroke();
        doc.fillColor('#18243A').font('Helvetica').fontSize(8).text(String(row.name || 'Class'), 44, y + 5, { width: 168, ellipsis: true });
        [row.total, row.present, row.absent, row.sick, row.unmarked].forEach((value, index) => doc.text(String(value), columns[index + 1] + 8, y + 5, { width: 50, align: 'center' }));
        y += 20;
      }
      doc.fillColor('#596B85').font('Helvetica').fontSize(8).text('Prepared from the school attendance register · Unmarked means no attendance entry has been recorded.', 36, 725, { width: 523 });
      doc.end();
      return;
    }
    for (const group of data.classes || []) {
      if (doc.y > 700) doc.addPage();
      doc.moveDown(0.7).fillColor(blue).font('Helvetica-Bold').fontSize(11).text(`${group.class_name} · ${group.status} · Teacher: ${group.class_teacher}`);
      doc.fillColor('#596B85').font('Helvetica-Bold').fontSize(8).text('ADM NO.                         LEARNER NAME                                                   STATUS', { continued: false });
      doc.moveTo(36, doc.y + 3).lineTo(559, doc.y + 3).strokeColor('#D8E1F0').lineWidth(0.6).stroke();
      doc.moveDown(0.35);
      for (const learner of group.learners || []) {
        if (doc.y > 755) doc.addPage();
        doc.fillColor('#18243A').font('Helvetica').fontSize(8)
          .text(String(learner.admission_no || '—'), 36, doc.y, { width: 120, continued: true })
          .text(String(learner.full_name || '—'), { width: 310, continued: true })
          .fillColor(learner.status === 'Absent' ? '#B42318' : learner.status === 'Present' ? '#18794E' : '#596B85')
          .text(String(learner.status || 'Not recorded'), { width: 90 });
      }
    }
    doc.end();
  });
}

module.exports = { createDailyRegisterPdf };
