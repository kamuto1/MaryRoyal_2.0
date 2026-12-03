import { describe, expect, it, vi } from 'vitest';
import {
  formatMpesaTimestamp,
  getMpesaConfig,
  initiateStkPush,
  isCallbackTokenValid,
  normalizeKenyanPhone,
  readStkCallback
} from '../../src/lib/mpesa-daraja.js';

const token = 'a'.repeat(64);
const config = {
  baseUrl: 'https://sandbox.safaricom.co.ke',
  callbackUrl: `https://mrs-preview.vercel.app/finance/mpesa/callback/${token}`,
  callbackToken: token,
  consumerKey: 'sandbox-key',
  consumerSecret: 'sandbox-secret',
  passkey: 'sandbox-passkey',
  shortcode: '174379'
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('M-Pesa Daraja sandbox helpers', () => {
  it('normalizes Kenyan mobile numbers and rejects non-Kenyan numbers', () => {
    expect(normalizeKenyanPhone('0712 345 678')).toBe('254712345678');
    expect(normalizeKenyanPhone('+254 712-345-678')).toBe('254712345678');
    expect(() => normalizeKenyanPhone('254201234567')).toThrow(/Kenyan M-Pesa/);
  });

  it('formats the Daraja timestamp in East Africa Time', () => {
    expect(formatMpesaTimestamp(new Date('2026-12-02T00:00:00.000Z'))).toBe('20261202030000');
  });

  it('builds the Vercel callback URL from the deployment host and token', () => {
    const result = getMpesaConfig({
      MPESA_ENVIRONMENT: 'sandbox',
      MPESA_CONSUMER_KEY: 'key',
      MPESA_CONSUMER_SECRET: 'secret',
      MPESA_SHORTCODE: '174379',
      MPESA_PASSKEY: 'passkey',
      MPESA_CALLBACK_TOKEN: token,
      VERCEL_URL: 'mrs-preview.vercel.app'
    });
    expect(result.callbackUrl).toBe(config.callbackUrl);
  });

  it('requires a public HTTPS callback when running locally', () => {
    expect(() => getMpesaConfig({
      MPESA_ENVIRONMENT: 'sandbox',
      MPESA_CONSUMER_KEY: 'key',
      MPESA_CONSUMER_SECRET: 'secret',
      MPESA_SHORTCODE: '174379',
      MPESA_PASSKEY: 'passkey',
      MPESA_CALLBACK_TOKEN: token
    })).toThrow(/public HTTPS callback/);
  });

  it('requests OAuth then starts STK Push with the configured paybill details', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'sandbox-access-token' }))
      .mockResolvedValueOnce(jsonResponse({
        ResponseCode: '0',
        MerchantRequestID: 'merchant-request',
        CheckoutRequestID: 'checkout-request',
        CustomerMessage: 'Success. Request accepted for processing'
      }));

    const result = await initiateStkPush(config, {
      phone: '254712345678',
      amount: 1250,
      accountReference: 'MRS123456789'
    }, fetchImpl);

    expect(result).toEqual({
      checkoutRequestId: 'checkout-request',
      merchantRequestId: 'merchant-request',
      customerMessage: 'Success. Request accepted for processing'
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[0][0]).toContain('/oauth/v1/generate?grant_type=client_credentials');
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toMatch(/^Basic /);

    const body = JSON.parse(fetchImpl.mock.calls[1][1].body);
    expect(body).toMatchObject({
      BusinessShortCode: '174379',
      TransactionType: 'CustomerPayBillOnline',
      Amount: 1250,
      PartyA: '254712345678',
      PartyB: '174379',
      PhoneNumber: '254712345678',
      CallBackURL: config.callbackUrl,
      AccountReference: 'MRS123456789',
      TransactionDesc: 'School fees'
    });
    expect(body.Password).toBeTruthy();
    expect(body.Timestamp).toMatch(/^\d{14}$/);
  });

  it('parses callback metadata and compares callback tokens without timing leaks', () => {
    expect(readStkCallback({
      Body: {
        stkCallback: {
          MerchantRequestID: 'merchant-request',
          CheckoutRequestID: 'checkout-request',
          ResultCode: 0,
          ResultDesc: 'Success',
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: 1250 },
              { Name: 'MpesaReceiptNumber', Value: 'TEST123' },
              { Name: 'PhoneNumber', Value: 254712345678 }
            ]
          }
        }
      }
    })).toMatchObject({
      checkoutRequestId: 'checkout-request',
      merchantRequestId: 'merchant-request',
      resultCode: 0,
      amount: 1250,
      phone: '254712345678',
      receiptNumber: 'TEST123'
    });
    expect(isCallbackTokenValid(token, token)).toBe(true);
    expect(isCallbackTokenValid('b'.repeat(64), token)).toBe(false);
    expect(readStkCallback({
      Body: { stkCallback: { CheckoutRequestID: 'checkout-request', ResultCode: null } }
    })).toBeNull();
  });
});
