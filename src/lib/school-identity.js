'use strict';

const path = require('node:path');

const DEFAULT_SCHOOL_IDENTITY = Object.freeze({
  name: 'Mary Royal School',
  abbreviation: 'MRS',
  address: 'P.O. Box 7774 - 40100, Kisumu, Kenya',
  poBox: '7774 - 40100',
  town: 'Kisumu',
  country: 'Kenya',
  motto: 'Hard Work Pays',
  phone: '+254 718 216 374',
  email: 'maryroyalschool81@gmail.com',
  crestPath: '/static/img/logo.webp'
});

function getSchoolIdentity(rawConfig = process.env.SCHOOL_CONFIG_JSON) {
  let config = {};
  if (rawConfig) {
    try {
      config = JSON.parse(rawConfig);
    } catch {
      throw new Error('SCHOOL_CONFIG_JSON must contain valid JSON.');
    }
  }

  const identity = config?.identity || {};
  const text = (key, fallback) => typeof identity[key] === 'string' && identity[key].trim()
    ? identity[key].trim()
    : fallback;
  const optionalText = (key, fallback) => typeof identity[key] === 'string'
    ? identity[key].trim()
    : fallback;

  return Object.freeze({
    name: text('name', DEFAULT_SCHOOL_IDENTITY.name),
    loginName: text('loginName', text('name', DEFAULT_SCHOOL_IDENTITY.name).replace(/\s+Eye,.*$/i, '')),
    abbreviation: text('abbreviation', DEFAULT_SCHOOL_IDENTITY.abbreviation),
    address: text('address', DEFAULT_SCHOOL_IDENTITY.address),
    poBox: text('poBox', DEFAULT_SCHOOL_IDENTITY.poBox),
    town: text('town', DEFAULT_SCHOOL_IDENTITY.town),
    country: text('country', DEFAULT_SCHOOL_IDENTITY.country),
    motto: text('motto', DEFAULT_SCHOOL_IDENTITY.motto),
    phone: optionalText('phone', DEFAULT_SCHOOL_IDENTITY.phone),
    email: optionalText('email', DEFAULT_SCHOOL_IDENTITY.email),
    crestPath: typeof identity.crestPath === 'string'
      ? identity.crestPath.trim()
      : DEFAULT_SCHOOL_IDENTITY.crestPath
  });
}

function getSchoolCrestFilePath(identity = getSchoolIdentity()) {
  const urlPath = String(identity.crestPath || '').trim();
  if (!urlPath.startsWith('/static/')) return null;
  const relativePath = urlPath.slice('/static/'.length).replace(/\\/g, '/');
  if (relativePath.split('/').some(segment => !segment || segment === '.' || segment === '..')) return null;
  const assetPath = path.resolve(__dirname, '..', '..', 'public', relativePath);
  const publicPath = path.resolve(__dirname, '..', '..', 'public');
  if (!assetPath.startsWith(`${publicPath}${path.sep}`)) return null;
  if (path.extname(assetPath).toLowerCase() === '.webp') {
    const pngPath = assetPath.replace(/\.webp$/i, '.png');
    try { if (require('node:fs').existsSync(pngPath)) return pngPath; } catch {}
  }
  return assetPath;
}

module.exports = { DEFAULT_SCHOOL_IDENTITY, getSchoolCrestFilePath, getSchoolIdentity };
