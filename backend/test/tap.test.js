import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

process.env.TAP_SECRET_KEY = 'sk_test_unit';
const tap = await import('../src/services/payment/tap.js');

const order = {
  id: 'ord-1',
  orderNumber: 'MDW-0001',
  total: '7.600',
  customerName: 'Noor Al Sabah',
  customerPhone: '96555551234',
};

let calls;
const realFetch = globalThis.fetch;
const answer = (status, body) => {
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
    return { ok: status < 400, status, json: async () => body };
  };
};

beforeEach(() => {
  calls = [];
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('opens a Tap charge for the order total with every payment method, and returns its page', async () => {
  answer(200, { id: 'chg_1', status: 'INITIATED', transaction: { url: 'https://checkout.tap.company/?token=x' } });
  const link = await tap.createPaymentLink({ order, lang: 'ar', callbackUrl: 'https://api.test/cb' });

  assert.deepEqual(link, { url: 'https://checkout.tap.company/?token=x', reference: 'chg_1' });
  const [call] = calls;
  assert.equal(call.url, 'https://api.tap.company/v2/charges');
  assert.equal(call.init.headers.Authorization, 'Bearer sk_test_unit');
  assert.equal(call.body.amount, 7.6);
  assert.equal(call.body.currency, 'KWD');
  assert.equal(call.body.source.id, 'src_all');
  assert.deepEqual(call.body.customer.phone, { country_code: '965', number: '55551234' });
  assert.equal(call.body.customer.first_name, 'Noor');
  assert.equal(call.body.customer.last_name, 'Al Sabah');
  assert.equal(call.body.redirect.url, 'https://api.test/cb');
  assert.equal(call.body.post.url, 'https://api.test/cb');
  assert.equal(call.body.reference.order, 'MDW-0001');
  assert.equal(call.body.metadata.udf1, 'ar');
  // The marketplace merchant is only sent when one is configured.
  assert.equal(call.body.merchant, undefined);
  // No expiry asked for: Tap's own default applies.
  assert.equal(call.body.transaction, undefined);
});

test('a link with an expiry asks Tap to stop taking payment after that many minutes', async () => {
  answer(200, { id: 'chg_e', status: 'INITIATED', transaction: { url: 'https://checkout.tap.company/?token=e' } });
  await tap.createPaymentLink({ order, lang: 'en', callbackUrl: 'https://api.test/cb', expiresInMinutes: 60 });
  assert.deepEqual(calls[0].body.transaction, { expiry: { period: 60, type: 'MINUTE' } });
});

test('the method chosen at checkout opens directly: KNET to the KNET page, a card to the card form', async () => {
  for (const [paymentMethod, source] of [['KNET', 'src_kw.knet'], ['CARD', 'src_card'], ['APPLE_PAY', 'src_all'], [undefined, 'src_all']]) {
    calls = [];
    answer(200, { id: 'chg_2', status: 'INITIATED', transaction: { url: 'https://checkout.tap.company/?token=y' } });
    await tap.createPaymentLink({ order: { ...order, paymentMethod }, lang: 'en', callbackUrl: 'https://api.test/cb' });
    assert.equal(calls[0].body.source.id, source, String(paymentMethod));
  }
});

test('says why Tap refused, and does not invent a payment page', async () => {
  answer(400, { errors: [{ code: '1105', description: 'Invalid amount' }] });
  await assert.rejects(
    tap.createPaymentLink({ order, lang: 'en', callbackUrl: 'https://api.test/cb' }),
    /Invalid amount/,
  );
  answer(200, { id: 'chg_2', status: 'INITIATED' });
  await assert.rejects(
    tap.createPaymentLink({ order, lang: 'en', callbackUrl: 'https://api.test/cb' }),
    /did not return a payment page/,
  );
});

test('only a captured charge is paid; a refused, cancelled or abandoned one has failed', async () => {
  const statusOf = async (tapStatus) => {
    answer(200, { id: 'chg_3', status: tapStatus, amount: 7.6, currency: 'KWD' });
    return tap.getPaymentStatus({ paymentId: 'chg_3' });
  };
  assert.deepEqual(
    [await statusOf('CAPTURED')].map((s) => [s.paid, s.failed, s.amount, s.currency, s.reference]),
    [[true, false, 7.6, 'KWD', 'chg_3']],
  );
  for (const waiting of ['INITIATED', 'IN_PROGRESS']) {
    const s = await statusOf(waiting);
    assert.deepEqual([s.paid, s.failed], [false, false], waiting);
  }
  for (const failed of ['DECLINED', 'CANCELLED', 'ABANDONED', 'FAILED', 'TIMEDOUT', 'VOID', 'RESTRICTED']) {
    const s = await statusOf(failed);
    assert.deepEqual([s.paid, s.failed], [false, true], failed);
  }
  assert.equal(calls.at(-1).url, 'https://api.tap.company/v2/charges/chg_3');
  assert.equal(calls.at(-1).init.method, 'GET');
});

test('is configured only with a secret key', () => {
  assert.equal(tap.isConfigured(), true);
  assert.equal(tap.name, 'tap');
});

test('how the customer paid is read from the charge: KNET, card brands, Apple Pay, Google Pay', () => {
  assert.equal(tap.methodFor({ source: { payment_method: 'KNET' } }), 'KNET');
  assert.equal(tap.methodFor({ source: { payment_method: 'VISA' } }), 'CARD');
  assert.equal(tap.methodFor({ source: { payment_method: 'MASTERCARD' } }), 'CARD');
  assert.equal(tap.methodFor({ source: { type: 'APPLE_PAY', payment_method: 'VISA' } }), 'APPLE_PAY');
  assert.equal(tap.methodFor({ source: { type: 'Apple Pay' } }), 'APPLE_PAY');
  assert.equal(tap.methodFor({ source: { type: 'GOOGLE_PAY', payment_method: 'MASTERCARD' } }), 'CARD');
  assert.equal(tap.methodFor({ card: { brand: 'Mada' } }), 'CARD');
  assert.equal(tap.methodFor({ source: { payment_method: 'SOMETHING_NEW' } }), null);
  assert.equal(tap.methodFor({}), null);
  assert.equal(tap.methodFor(null), null);
});

test('the payment status carries how the customer paid, so Reports can tell KNET from cards', async () => {
  answer(200, { id: 'chg_9', status: 'CAPTURED', amount: 3.3, currency: 'KWD', source: { payment_method: 'KNET' } });
  const knet = await tap.getPaymentStatus({ paymentId: 'chg_9' });
  assert.deepEqual([knet.paid, knet.method], [true, 'KNET']);
  answer(200, { id: 'chg_10', status: 'CAPTURED', amount: 3.3, currency: 'KWD', source: { payment_method: 'VISA' } });
  assert.equal((await tap.getPaymentStatus({ paymentId: 'chg_10' })).method, 'CARD');
  answer(200, { id: 'chg_11', status: 'DECLINED', amount: 3.3, currency: 'KWD' });
  const declined = await tap.getPaymentStatus({ paymentId: 'chg_11' });
  assert.deepEqual([declined.paid, declined.failed, declined.method], [false, true, null]);
});
