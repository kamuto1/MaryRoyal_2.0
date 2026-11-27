'use strict';

const USERNAME_CONFLICT_CONSTRAINTS = new Set([
  'profiles_username_key',
  'profiles_username_normalized_unique'
]);

function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

function isUsernameConflict(error) {
  return Boolean(error && error.code === '23505' && USERNAME_CONFLICT_CONSTRAINTS.has(error.constraint));
}

module.exports = { normalizeUsername, isUsernameConflict };
