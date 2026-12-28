import crypto from 'node:crypto';

const API = 'https://api.paystack.co';

// Paystack signs every webhook with HMAC-SHA512 of the raw request body, using your secret key.
export function verifySignature(rawBody, signature, secret) {
  if (!secret || !signature || !Buffer.isBuffer(rawBody)) return false;
  const expected = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Talks to Paystack. With no secret key (local testing only) it runs in a simulation mode: the "payment page" is
// one of our own pages with a button, and a payment counts as paid once that button is pressed.
export function createPaystack({ secretKey, clientOrigin, isProd, fetchImpl = fetch, timeoutMs = 12000 }) {
  const mock = !secretKey;
  if (mock && isProd) throw new Error('PAYSTACK_SECRET_KEY must be set in production.');
  const paid = new Set();
  const failing = new Set(); // simulation only: cards (authorisation codes) that decline

  async function call(path, init) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${API}${path}`, {
        ...init,
        signal: controller.signal,
        headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.status) throw new Error(body?.message ?? `Paystack returned ${res.status}`);
      return body.data;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    mock,
    // Starts a payment. `amountKobo` is in kobo (naira x 100).
    async initialize({ email, amountKobo, reference, callbackUrl, metadata, mockPath = '/checkout/mock', cardOnly = false }) {
      if (mock) {
        return { authorizationUrl: `${clientOrigin.replace(/\/$/, '')}${mockPath}?reference=${encodeURIComponent(reference)}`, accessCode: 'mock' };
      }
      const d = await call('/transaction/initialize', {
        method: 'POST',
        body: JSON.stringify({ email, amount: amountKobo, currency: 'NGN', reference, callback_url: callbackUrl, metadata, ...(cardOnly ? { channels: ['card'] } : {}) }),
      });
      return { authorizationUrl: d.authorization_url, accessCode: d.access_code };
    },
    // Asks Paystack what really happened to a payment. Never trust the browser's word for it.
    async verify(reference) {
      if (mock) return paid.has(reference) ? { status: 'success', amountKobo: null, currency: 'NGN', reference, authorization: { code: `AUTH_mock_${reference}`, reusable: true, last4: '4081', brand: 'visa' } } : { status: 'abandoned', reference };
      const d = await call(`/transaction/verify/${encodeURIComponent(reference)}`, { method: 'GET' });
      const a = d.authorization;
      return {
        status: d.status, amountKobo: d.amount, currency: d.currency, reference: d.reference,
        authorization: a?.authorization_code ? { code: a.authorization_code, reusable: a.reusable === true, last4: a.last4 ?? null, brand: a.brand ?? a.card_type ?? null } : null,
      };
    },
    // Takes money from a card the customer saved with their first payment (a monthly instalment). The reference makes
    // it safe to repeat: Paystack refuses a reference it has already seen, so one reference can only ever charge once.
    async chargeAuthorization({ email, amountKobo, reference, authorizationCode, metadata }) {
      if (mock) {
        if (paid.has(reference)) return { status: 'success', reference, amountKobo, currency: 'NGN' };
        if (failing.has(authorizationCode)) return { status: 'failed', reference, message: 'Insufficient funds (simulation)' };
        paid.add(reference);
        return { status: 'success', reference, amountKobo, currency: 'NGN' };
      }
      const d = await call('/transaction/charge_authorization', {
        method: 'POST',
        body: JSON.stringify({ email, amount: amountKobo, currency: 'NGN', reference, authorization_code: authorizationCode, metadata }),
      });
      return { status: d.status, reference: d.reference ?? reference, amountKobo: d.amount, currency: d.currency, message: d.gateway_response ?? null };
    },
    // Simulation only: make a saved card decline (or work again).
    mockSetCardFailing(authorizationCode, on = true) {
      if (!mock) throw new Error('Simulation is off');
      if (on) failing.add(authorizationCode); else failing.delete(authorizationCode);
    },
    // Simulation only.
    markMockPaid(reference) {
      if (!mock) throw new Error('Simulation is off');
      paid.add(reference);
    },
  };
}
