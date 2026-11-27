'use strict';

/**
 * password.js - Password hashing and verification using PostgreSQL pgcrypto
 *
 * Uses the database's crypt() + gen_salt('bf') for bcrypt hashing,
 * keeping all hashing consistent with the seed data.
 */

const { queryOne } = require('../db/connection');

/**
 * Hash a plaintext password using pgcrypto bcrypt
 * @param {string} password - Plaintext password
 * @returns {Promise<string>} Bcrypt hash
 */
async function hashPassword(password) {
  const result = await queryOne(
    "SELECT crypt($1, gen_salt('bf')) AS hash",
    [password]
  );
  return result.hash;
}

/**
 * Verify a plaintext password against a stored hash
 * @param {string} password - Plaintext password
 * @param {string} hash - Stored bcrypt hash
 * @returns {Promise<boolean>} True if password matches
 */
async function verifyPassword(password, hash) {
  const result = await queryOne(
    'SELECT crypt($1, $2) = $2 AS valid',
    [password, hash]
  );
  return result.valid;
}

module.exports = { hashPassword, verifyPassword };
