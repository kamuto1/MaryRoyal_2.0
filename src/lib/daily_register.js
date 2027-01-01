const ExcelJS = require('exceljs');
const { getSchoolIdentity } = require('./school-identity');
const { query, queryOne, queryAll } = require('../db/connection');
const { logAudit } = require('../middleware/auth');

// Kenyan statutory public holidays (MM-DD)
const KENYA_FIXED_HOLIDAYS = [
  '01-01', // New Year's Day
  '05-01', // Labour Day
  '06-01', // Madaraka Day
  '10-10', // Utamaduni Day
  '10-20', // Mashujaa Day
  '12-12', // Jamhuri Day
  '12-25', // Christmas Day
  '12-26'  // Boxing / Utumishi Day
];

// 2027 movable Kenyan holidays; Eid dates are approximate and moon-dependent.
const KENYA_MOVABLE_HOLIDAYS_2027 = [
  '2027-03-26', // Good Friday
  '2027-03-29', // Easter Monday
  '2027-03-10', // Eid al-Fitr (approx)
  '2027-05-17'  // Eid al-Adha (approx)
];

/**
 * Checks whether a given date is an official Kenyan school day (weekday & not public holiday)
 */
function isSchoolDay(dateObj) {
  const day = dateObj.getDay(); // 0 = Sun, 6 = Sat
  if (day === 0 || day === 6) return false;

  const mm = String(dateObj.getMonth() + 1).padStart(2, '0');
  const dd = String(dateObj.getDate()).padStart(2, '0');
  const mmdd = `${mm}-${dd}`;
  if (KENYA_FIXED_HOLIDAYS.includes(mmdd)) return false;

  const yyyy = dateObj.getFullYear();
  const yyyymmdd = `${yyyy}-${mmdd}`;
  if (KENYA_MOVABLE_HOLIDAYS_2027.includes(yyyymmdd)) return false;

  return true;
}

/**
 * Formats a Date object into Africa/Nairobi local time parts
 */
function getNairobiTimeParts(dateObj = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const parts = formatter.formatToParts(dateObj);
  const get = (type) => parts.find(p => p.type === type)?.value || '';
  return {
    year: parseInt(get('year'), 10),
    month: parseInt(get('month'), 10),
    day: parseInt(get('day'), 10),
    hour: parseInt(get('hour'), 10),
    minute: parseInt(get('minute'), 10),
    dateStr: `${get('year')}-${get('month')}-${get('day')}`,
    timeStr: `${get('hour')}:${get('minute')}`
  };
}

/**
 * Accepts a Date, an ISO date string (e.g. 2027-11-20) or a timestamp.
 * Tests and routes pass a target date string; without this conversion
 * dateObj.getDay() throws and the register page cannot render.
 */
function toDate(value) {
  if (value instanceof Date) return value;
  if (typeof value === 'string') {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0);
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

/**
 * Checks the daily register compilation and download status.
 * `fakeTime` ("HH:MM") overrides only the clock for testability.
 */
async function getDailyRegisterStatus(currentDate = new Date(), fakeTime = null) {
  const dateObj = toDate(currentDate);
  const nairobi = getNairobiTimeParts(dateObj);
  const schoolDay = isSchoolDay(dateObj);

  if (!schoolDay) {
    return {
      isSchoolDay: false,
      isDue: false,
      status: 'holiday_or_weekend',
      message: 'No daily register on weekends or public holidays'
    };
  }

  // A fake clock changes only the hour/minute, never the target date.
  let hour = nairobi.hour;
  let minute = nairobi.minute;
  if (typeof fakeTime === 'string' && /^\d{1,2}:\d{2}$/.test(fakeTime)) {
    const [fakeHour, fakeMinute] = fakeTime.split(':').map(Number);
    if (fakeHour >= 0 && fakeHour <= 23 && fakeMinute >= 0 && fakeMinute <= 59) {
      hour = fakeHour;
      minute = fakeMinute;
    }
  }
  const isPast10 = hour > 10 || (hour === 10 && minute >= 0);

  // Check if downloaded today
  const download = await queryOne(
    `SELECT d.*, p.full_name AS downloader_name
     FROM daily_register_downloads d
     JOIN profiles p ON p.id = d.downloaded_by
     WHERE d.register_date = $1
     ORDER BY d.downloaded_at DESC LIMIT 1`,
    [nairobi.dateStr]
  );

  if (download) {
    const dlParts = getNairobiTimeParts(new Date(download.downloaded_at));
    return {
      isSchoolDay: true,
      isPast10,
      isDue: false,
      status: 'downloaded',
      downloadedAt: dlParts.timeStr,
      downloadedBy: download.downloader_name,
      indicatorText: `Downloaded at ${dlParts.timeStr} by ${download.downloader_name}`
    };
  }

  if (isPast10) {
    return {
      isSchoolDay: true,
      isPast10: true,
      isDue: true,
      status: 'due',
      indicatorText: 'Download due'
    };
  }

  return {
    isSchoolDay: true,
    isPast10: false,
    isDue: false,
    status: 'before_10',
    indicatorText: null
  };
}

/**
 * Compiles the whole school daily attendance register
 */
async function compileDailyRegister(dateStr) {
  // All active classes
  const classes = await queryAll(
    `SELECT c.id, c.name, c.grade, p.full_name AS class_teacher_name
     FROM classes c LEFT JOIN profiles p ON c.class_teacher_id = p.id
     ORDER BY c.grade ASC, c.name ASC`
  );

  // Registers completed for this date
  const completedRegisters = await queryAll(
    'SELECT class_id FROM attendance_registers WHERE date = $1',
    [dateStr]
  );
  const completedClassIds = new Set(completedRegisters.map(r => r.class_id));

  // Attendance records for this date
  const records = await queryAll(
    `SELECT ar.learner_id, ar.status
     FROM attendance_records ar
     JOIN attendance_registers reg ON reg.id = ar.register_id
     WHERE reg.date = $1`,
    [dateStr]
  );
  const recordMap = new Map();
  records.forEach(r => recordMap.set(r.learner_id, r.status));

  // All active learners
  const learners = await queryAll(
    `SELECT id, admission_no, full_name, class_id
     FROM learners
     WHERE status = 'active'
     ORDER BY admission_no ASC`
  );

  const compiledClasses = [];
  let totalPresent = 0;
  let totalAbsent = 0;
  let totalLate = 0;
  let totalNotRecorded = 0;

  for (const c of classes) {
    const isClassRecorded = completedClassIds.has(c.id);
    const classLearners = learners.filter(l => l.class_id === c.id);

    const mappedLearners = classLearners.map(l => {
      let status = 'Not recorded';
      if (isClassRecorded) {
        status = recordMap.get(l.id) || 'present'; // default present if registered
      }
      if (status.toLowerCase() === 'present') totalPresent++;
      else if (status.toLowerCase() === 'absent') totalAbsent++;
      else if (status.toLowerCase() === 'late') totalLate++;
      else totalNotRecorded++;

      return {
        id: l.id,
        admission_no: l.admission_no,
        full_name: l.full_name,
        status: status.charAt(0).toUpperCase() + status.slice(1)
      };
    });

    compiledClasses.push({
      class_id: c.id,
      class_name: c.name,
      grade: c.grade,
      class_teacher: c.class_teacher_name || 'Unassigned',
      enrolled: classLearners.length,
      present: mappedLearners.filter(l => l.status === 'Present').length,
      absent: mappedLearners.filter(l => l.status === 'Absent').length,
      is_recorded: isClassRecorded,
      status: isClassRecorded ? 'Recorded' : 'Not recorded',
      learners: mappedLearners
    });
  }

  return {
    date: dateStr,
    totalLearners: learners.length,
    totalPresent,
    totalAbsent,
    totalLate,
    totalNotRecorded,
    classes: compiledClasses
  };
}

/**
 * Generates an Excel buffer for the daily register
 */
async function generateRegisterExcel(compiledData) {
  const workbook = new ExcelJS.Workbook();
  const school = getSchoolIdentity();

  // Summary sheet
  const summaryData = [
    [school.name.toLocaleUpperCase('en')],
    [school.address],
    ['DAILY ATTENDANCE REGISTER COMPILATION'],
    ['Date:', compiledData.date],
    ['Total Enrolled Active Learners:', compiledData.totalLearners],
    ['Present:', compiledData.totalPresent],
    ['Absent:', compiledData.totalAbsent],
    ['Late:', compiledData.totalLate],
    ['Not Recorded:', compiledData.totalNotRecorded],
    [],
    ['Class', 'Recorded Status', 'Enrolled', 'Present', 'Absent', 'Late', 'Not Recorded']
  ];

  compiledData.classes.forEach(c => {
    const pres = c.learners.filter(l => l.status.toLowerCase() === 'present').length;
    const abs = c.learners.filter(l => l.status.toLowerCase() === 'absent').length;
    const lte = c.learners.filter(l => l.status.toLowerCase() === 'late').length;
    const nr = c.learners.filter(l => l.status.toLowerCase() === 'not recorded').length;
    summaryData.push([
      c.class_name,
      c.is_recorded ? 'Complete' : 'Not recorded',
      c.learners.length,
      pres,
      abs,
      lte,
      nr
    ]);
  });

  const wsSummary = workbook.addWorksheet('Summary');
  summaryData.forEach(row => wsSummary.addRow(row));

  // Detailed sheet with every learner
  const detailData = [
    ['Class', 'Admission No', 'Learner Full Name', 'Status', 'Date']
  ];

  compiledData.classes.forEach(c => {
    c.learners.forEach(l => {
      detailData.push([
        c.class_name,
        l.admission_no,
        l.full_name,
        l.status,
        compiledData.date
      ]);
    });
  });

  const wsDetail = workbook.addWorksheet('All Learners');
  detailData.forEach(row => wsDetail.addRow(row));

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/**
 * Record and audit a register download
 */
async function recordRegisterDownload(dateStr, userId, fileType) {
  const res = await query(
    `INSERT INTO daily_register_downloads (register_date, downloaded_by, file_type, downloaded_at)
     VALUES ($1, $2, $3, NOW()) RETURNING id`,
    [dateStr, userId, fileType]
  );
  await logAudit(userId, 'DOWNLOAD_DAILY_REGISTER', 'daily_register_downloads', res.rows[0].id, null, {
    register_date: dateStr,
    file_type: fileType
  });
  return res.rows[0].id;
}

module.exports = {
  isSchoolDay,
  getNairobiTimeParts,
  getDailyRegisterStatus,
  compileDailyRegister,
  generateRegisterExcel,
  recordRegisterDownload,
  KENYA_FIXED_HOLIDAYS,
  KENYA_MOVABLE_HOLIDAYS_2027
};
