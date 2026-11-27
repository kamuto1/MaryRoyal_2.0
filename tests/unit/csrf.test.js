import { describe, it, expect, vi, afterEach } from 'vitest';
const { verifyRequestOrigin } = require('../../src/middleware/csrf');

function makeRequest(method, headers = {}) {
  return {
    method,
    protocol: (headers.origin?.startsWith('https:') || headers.referer?.startsWith('https:')) ? 'https' : 'http',
    get: (name) => headers[name.toLowerCase()] || null
  };
}

function makeResponse() {
  const res = { status: vi.fn(), send: vi.fn() };
  res.status.mockReturnValue(res);
  return res;
}

describe('state-changing request origin validation', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('allows a same-origin form request', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const next = vi.fn();
    verifyRequestOrigin(makeRequest('POST', { origin: 'https://school.example', host: 'school.example' }), makeResponse(), next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('uses the same-origin referrer when the browser reports an opaque origin', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const next = vi.fn();
    verifyRequestOrigin(makeRequest('POST', {
      origin: 'null',
      referer: 'https://school.example/login',
      host: 'school.example'
    }), makeResponse(), next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('rejects opaque-origin requests without a same-origin referrer', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const next = vi.fn();
    const res = makeResponse();
    verifyRequestOrigin(makeRequest('POST', {
      origin: 'null',
      referer: 'https://attacker.example/login',
      host: 'school.example'
    }), res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects a cross-origin form request', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const next = vi.fn();
    const res = makeResponse();
    verifyRequestOrigin(makeRequest('POST', { origin: 'https://attacker.example', host: 'school.example' }), res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects a scheme downgrade even when the host matches', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const next = vi.fn();
    const res = makeResponse();
    const req = makeRequest('POST', { origin: 'http://school.example', host: 'school.example' });
    req.protocol = 'https';
    verifyRequestOrigin(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects state-changing browser requests with no source header', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const next = vi.fn();
    const res = makeResponse();
    verifyRequestOrigin(makeRequest('DELETE', { host: 'school.example' }), res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('does not block safe reads', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const next = vi.fn();
    verifyRequestOrigin(makeRequest('GET'), makeResponse(), next);
    expect(next).toHaveBeenCalledOnce();
  });
});
