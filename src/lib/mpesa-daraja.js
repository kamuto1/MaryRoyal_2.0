'use strict';

const SANDBOX_URL = 'https://sandbox.safaricom.co.ke';
const CALLBACK_SUFFIX = '/finance/mpesa/callback/';

class MpesaConfigurationError extends Error {}

function getMpesaConfig(env = process.env) {
  const missing = [
    'MPESA_CONSUMER_KEY',
    'MPESA_CONSUMER_SECRET',
    'MPESA_SHORTCODE',
    'MPESA_PASSKEY',
    'MPESA_CALLBACK_TOKEN'
  ].filter(name => !env[name]);

  if (missing.length) {
    throw new MpesaConfigurationError('M-Pesa sandbox configuration is incomplete.');
  }
  if ((env.MPESA_ENVIRONMENT || 'sandbox') !== 'sandbox') {
    throw new MpesaConfigurationError('Only the M-Pesa sandbox environment is enabled.');
  }
  if (!/^[0-9]{5,8}$/.test(env.MPESA_SHORTCODE)) {
    throw new MpesaConfigurationError('The M-Pesa shortcode is invalid.');
  }
  if (!/^[a-f0-9]{64}$/i.test(env.MPESA_CALLBACK_TOKEN)) {
    throw new MpesaConfigurationError('The M-Pesa callback token must be 64 hexadecimal characters.');
  }

  const callbackUrl = env.MPESA_CALLBACK_URL
    || (env.VERCEL_URL
      ? `https://${env.VERCEL_URL}${CALLBACK_SUFFIX}${env.MPESA_CALLBACK_TOKEN}`
      : '');
  if (!callbackUrl) {
    throw new MpesaConfigurationError('M-Pesa needs a public HTTPS callback URL.');
  }

  let parsedCallbackUrl;
  try {
    parsedCallbackUrl = new URL(callbackUrl);
  } catch {
    throw new MpesaConfigurationError('The M-Pesa callback URL is invalid.');
  }
  const expectedPath = `${CALLBACK_SUFFIX}${env.MPESA_CALLBACK_TOKEN}`;
  if (parsedCallbackUrl.protocol !== 'https:'
      || parsedCallbackUrl.pathname !== expectedPath
      || parsedCallbackUrl.search
      || parsedCallbackUrl.hash) {
    throw new MpesaConfigurationError('The callback URL must be HTTPS and end with the configured callback token.');
  }

  return {
    baseUrl: SANDBOX_URL,
    callbackUrl: parsedCallbackUrl.toString(),
    consumerKey: env.MPESA_CONSUMER_KEY,
    consumerSecret: env.MPESA_CONSUMER_SECRET,
    passkey: env.MPESA_PASSKEY,
    shortcode: env.MPESA_SHORTCODE,
    callbackToken: env.MPESA_CALLBACK_TOKEN
  };
}

function isMpesaConfigured(env = process.env) {
  try {
    getMpesaConfig(env);
    return true;
  } catch (error) {
    if (error instanceof MpesaConfigurationError) return false;
    throw error;
  }
}

function normalizeKenyanPhone(input) {
  const compact = String(input || '').trim().replace(/[\s()-]/g, '');
  const withoutPlus = compact.startsWith('+') ? compact.slice(1) : compact;
  const international = withoutPlus.startsWith('0')
    ? `254${withoutPlus.slice(1)}`
    : withoutPlus;
  if (!/^254[17]\d{8}$/.test(international)) {
    throw new TypeError('Enter a valid Kenyan M-Pesa mobile number.');
  }
  return international;
}

function formatMpesaTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}${values.month}${values.day}${values.hour}${values.minute}${values.second}`;
}

function mpesaPassword(shortcode, passkey, timestamp) {
  return Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
}

async function responseJson(response, action) {
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`M-Pesa ${action} returned an invalid response.`);
  }
  if (!response.ok) {
    throw new Error(`M-Pesa ${action} failed (HTTP ${response.status}).`);
  }
  return payload;
}

async function initiateStkPush(config, { phone, amount, accountReference }, fetchImpl = globalThis.fetch) {
  const authorization = `Basic ${Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString('base64')}`;
  const tokenResponse = await fetchImpl(
    `${config.baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
    { headers: { Authorization: authorization }, signal: AbortSignal.timeout(15000) }
  );
  const tokenPayload = await responseJson(tokenResponse, 'authentication');
  if (typeof tokenPayload.access_token !== 'string' || !tokenPayload.access_token) {
    throw new Error('M-Pesa authentication returned no access token.');
  }

  const timestamp = formatMpesaTimestamp();
  const pushResponse = await fetchImpl(
    `${config.baseUrl}/mpesa/stkpush/v1/processrequest`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenPayload.access_token}`,
        'Content-Type': 'application/json'
      },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        BusinessShortCode: config.shortcode,
        Password: mpesaPassword(config.shortcode, config.passkey, timestamp),
        Timestamp: timestamp,
        TransactionType: 'CustomerPayBillOnline',
        Amount: amount,
        PartyA: phone,
        PartyB: config.shortcode,
        PhoneNumber: phone,
        CallBackURL: config.callbackUrl,
        AccountReference: accountReference,
        TransactionDesc: 'School fees'
      })
    }
  );
  const pushPayload = await responseJson(pushResponse, 'STK Push');
  if (String(pushPayload.ResponseCode) !== '0'
      || !pushPayload.CheckoutRequestID
      || !pushPayload.MerchantRequestID) {
    throw new Error('M-Pesa did not accept the STK Push request.');
  }

  return {
    checkoutRequestId: String(pushPayload.CheckoutRequestID),
    merchantRequestId: String(pushPayload.MerchantRequestID),
    customerMessage: String(pushPayload.CustomerMessage || 'Check your phone to complete payment.')
  };
}

function readStkCallback(payload) {
  const callback = payload?.Body?.stkCallback;
  const resultCode = callback?.ResultCode;
  const validResultCode = (typeof resultCode === 'number' && Number.isInteger(resultCode))
    || (typeof resultCode === 'string' && /^-?\d+$/.test(resultCode));
  if (!callback || !callback.CheckoutRequestID || !validResultCode) {
    return null;
  }
  const items = callback.CallbackMetadata?.Item || [];
  const metadata = Object.fromEntries(items.map(item => [item.Name, item.Value]));
  return {
    checkoutRequestId: String(callback.CheckoutRequestID),
    merchantRequestId: callback.MerchantRequestID ? String(callback.MerchantRequestID) : null,
    resultCode: Number(resultCode),
    resultDescription: String(callback.ResultDesc || '').slice(0, 250),
    amount: metadata.Amount === undefined ? null : Number(metadata.Amount),
    phone: metadata.PhoneNumber === undefined ? null : String(metadata.PhoneNumber),
    receiptNumber: metadata.MpesaReceiptNumber ? String(metadata.MpesaReceiptNumber) : null
  };
}

function isCallbackTokenValid(supplied, expected) {
  if (!/^[a-f0-9]{64}$/i.test(supplied || '')
      || !/^[a-f0-9]{64}$/i.test(expected || '')) return false;
  const suppliedBuffer = Buffer.from(supplied, 'hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  return require('node:crypto').timingSafeEqual(suppliedBuffer, expectedBuffer);
}

module.exports = {
  MpesaConfigurationError,
  formatMpesaTimestamp,
  getMpesaConfig,
  initiateStkPush,
  isCallbackTokenValid,
  isMpesaConfigured,
  mpesaPassword,
  normalizeKenyanPhone,
  readStkCallback
};
