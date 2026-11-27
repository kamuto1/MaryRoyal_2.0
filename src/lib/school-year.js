'use strict';

const CURRENT_SCHOOL_YEAR = 2027;
let currentSchoolYear = CURRENT_SCHOOL_YEAR;

function getCurrentSchoolYear() {
  return currentSchoolYear;
}

function setCurrentSchoolYear(year) {
  const parsed = Number(year);
  if (Number.isInteger(parsed) && parsed >= 2020 && parsed <= 2100) {
    currentSchoolYear = parsed;
  }
}

module.exports = { CURRENT_SCHOOL_YEAR, getCurrentSchoolYear, setCurrentSchoolYear };
