'use strict';

const REQUIREMENT_CATEGORIES = [
  'Textbooks',
  'Reading',
  'Stationery',
  'Art',
  'Classroom',
  'Hygiene',
  'Uniform',
  'Other'
];

class FeeScheduleValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FeeScheduleValidationError';
  }
}

function parseRows(body, key, label, maxRows) {
  let rows;
  try {
    rows = JSON.parse(body[key] || '[]');
  } catch {
    throw new FeeScheduleValidationError(`${label} could not be read. Please review the entries and try again.`);
  }
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > maxRows) {
    throw new FeeScheduleValidationError(`${label} must contain between 1 and ${maxRows} entries.`);
  }
  return rows;
}

function text(value, label, required = false, maxLength = 180) {
  const result = String(value ?? '').trim();
  if (required && !result) throw new FeeScheduleValidationError(`${label} is required.`);
  if (result.length > maxLength) throw new FeeScheduleValidationError(`${label} must be ${maxLength} characters or fewer.`);
  return result;
}

function amount(value, label, allowZero = true) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || (!allowZero && parsed === 0)) {
    throw new FeeScheduleValidationError(`${label} must be a whole-number amount in KES.`);
  }
  return parsed;
}

function parseFeeScheduleInput(body) {
  const feeItems = parseRows(body, 'fee_items', 'Term fees', 12).map((item, index) => {
    const row = {
      label: text(item.label, `Term fee ${index + 1}`, true, 100),
      term1: amount(item.term1, `Term fee ${index + 1}, Term 1`),
      term2: amount(item.term2, `Term fee ${index + 1}, Term 2`),
      term3: amount(item.term3, `Term fee ${index + 1}, Term 3`),
      condition: text(item.condition, `Term fee ${index + 1} condition`, false, 40)
    };
    if (row.term1 + row.term2 + row.term3 === 0) {
      throw new FeeScheduleValidationError(`Term fee ${index + 1} must have an amount in at least one term.`);
    }
    return row;
  });

  const uniformItems = parseRows(body, 'uniform_items', 'Uniform items', 20).map((item, index) => ({
    label: text(item.label, `Uniform item ${index + 1}`, true, 100),
    amount: amount(item.amount, `Uniform item ${index + 1} price`, false)
  }));
  const newLearnerFees = parseRows(body, 'new_learner_fees', 'New-learner fees', 10).map((item, index) => ({
    label: text(item.label, `New-learner fee ${index + 1}`, true, 100),
    amount: amount(item.amount, `New-learner fee ${index + 1}`, false)
  }));
  const optionalItems = parseRows(body, 'optional_items', 'Optional items', 10).map((item, index) => ({
    label: text(item.label, `Optional item ${index + 1}`, true, 100),
    amount: amount(item.amount, `Optional item ${index + 1}`, false),
    frequency: text(item.frequency, `Optional item ${index + 1} frequency`, true, 40)
  }));
  const paymentMethods = parseRows(body, 'payment_methods', 'Payment methods', 10).map((item, index) => ({
    paybill: text(item.paybill, `Payment method ${index + 1} paybill`, true, 40),
    account: text(item.account, `Payment method ${index + 1} account`, true, 60),
    active: item.active === true
  }));
  const requirements = parseRows(body, 'requirements', 'Requirements', 50).map((item, index) => {
    const category = text(item.category, `Requirement ${index + 1} category`, true, 40);
    if (!REQUIREMENT_CATEGORIES.includes(category)) {
      throw new FeeScheduleValidationError(`Requirement ${index + 1} has an invalid category.`);
    }
    return {
      category,
      item: text(item.item, `Requirement ${index + 1}`, true, 120),
      specification: text(item.specification, `Requirement ${index + 1} specification`),
      publisher: text(item.publisher, `Requirement ${index + 1} publisher`, false, 100),
      quantity: text(item.quantity, `Requirement ${index + 1} quantity`, false, 40),
      unit: text(item.unit, `Requirement ${index + 1} unit`, false, 30),
      term: text(item.term, `Requirement ${index + 1} term`, false, 40),
      required: item.required === true
    };
  });

  return {
    feeItems,
    uniformItems,
    newLearnerFees,
    optionalItems,
    paymentMethods,
    paymentNote: text(body.payment_note, 'Payment note', false, 500),
    paymentPhone: text(body.payment_phone, 'Payment phone', false, 40),
    requirements
  };
}

function calculateTotals(feeItems) {
  const termTotals = [0, 0, 0];
  for (const item of feeItems) {
    termTotals[0] += Number(item.term1);
    termTotals[1] += Number(item.term2);
    termTotals[2] += Number(item.term3);
  }
  return {
    termTotals,
    yearTotal: termTotals.reduce((sum, total) => sum + total, 0)
  };
}

function calculateUniformTotal(uniformItems) {
  return uniformItems.reduce((sum, item) => sum + Number(item.amount), 0);
}

module.exports = {
  FeeScheduleValidationError,
  REQUIREMENT_CATEGORIES,
  calculateUniformTotal,
  calculateTotals,
  parseFeeScheduleInput
};
