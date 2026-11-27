/**
 * CBE Summative Grading Formula (Section 10.2 / DEC-023)
 * Exact Excel logic:
 * =IF(F5>=90,"EE1",IF(F5>=75,"EE2",IF(F5>=58,"ME1",IF(F5>=41,"ME2",IF(F5>=31,"AE1",IF(F5>=21,"AE2",IF(F5>=10,"BE1","BE2")))))))
 *
 * @param {number|string|null} score - Raw numeric score
 * @param {number} maxMarks - Maximum marks (default 100)
 * @returns {{ grade: string, label: string }}
 */
function calculateGrade(score, maxMarks = 100) {
  if (score === null || score === undefined || score === '' || isNaN(Number(score))) {
    return { grade: '-', label: '-' };
  }

  // F5 is the standardized score out of 100
  const numScore = Number(score);
  const f5 = maxMarks === 100 ? numScore : (numScore / maxMarks) * 100;

  let grade;
  let label;

  if (f5 >= 90) {
    grade = 'EE1';
    label = 'Exceeding Expectations (Level 1)';
  } else if (f5 >= 75) {
    grade = 'EE2';
    label = 'Exceeding Expectations (Level 2)';
  } else if (f5 >= 58) {
    grade = 'ME1';
    label = 'Meeting Expectations (Level 1)';
  } else if (f5 >= 41) {
    grade = 'ME2';
    label = 'Meeting Expectations (Level 2)';
  } else if (f5 >= 31) {
    grade = 'AE1';
    label = 'Approaching Expectations (Level 1)';
  } else if (f5 >= 21) {
    grade = 'AE2';
    label = 'Approaching Expectations (Level 2)';
  } else if (f5 >= 10) {
    grade = 'BE1';
    label = 'Below Expectations (Level 1)';
  } else {
    grade = 'BE2';
    label = 'Below Expectations (Level 2)';
  }

  return { grade, label };
}

module.exports = {
  calculateGrade
};
