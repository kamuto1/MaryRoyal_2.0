'use strict';


const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Validate browser request origin for state-changing form submissions. */
function verifyRequestOrigin(req, res, next) {
  const mpesaCallback = req.method === 'POST'
    && /^\/finance\/mpesa\/callback\/[a-f0-9]{64}$/i.test(req.path);
  if (!MUTATING_METHODS.has(req.method) || process.env.NODE_ENV === 'test' || mpesaCallback) return next();
  const origin = req.get('origin');
  const source = origin && origin !== 'null' ? origin : req.get('referer');
  if (!source) return res.status(403).send('Request origin could not be verified.');
  try {
    const sourceUrl = new URL(source);
    const expectedOrigin = `${req.protocol}://${req.get('host')}`;
    const configuredOrigins = (process.env.APP_ORIGINS || '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean);
    if ((!configuredOrigins.includes(sourceUrl.origin) && sourceUrl.origin !== expectedOrigin)
        || sourceUrl.origin === 'null') {
      return res.status(403).send('Request origin could not be verified.');
    }
  } catch {
    return res.status(403).send('Request origin could not be verified.');
  }
  next();
}

module.exports = { verifyRequestOrigin };
