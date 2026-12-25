import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paymentLinkMinutes } from '../src/services/settingService.js';
import { answerFor, phoneKey } from '../src/services/unpaidCancelService.js';

test('the payment link lasts the setting, kept within what Tap accepts (5 to 60 minutes)', () => {
  assert.equal(paymentLinkMinutes({}), 60, 'default');
  assert.equal(paymentLinkMinutes({ paymentLinkMinutes: '15' }), 15);
  assert.equal(paymentLinkMinutes({ paymentLinkMinutes: '1' }), 5);
  assert.equal(paymentLinkMinutes({ paymentLinkMinutes: '240' }), 60);
  assert.equal(paymentLinkMinutes({ paymentLinkMinutes: 'soon' }), 60);
});

test('the phone matches however the bot writes it', () => {
  assert.equal(phoneKey('+965 5555 1234'), '55551234');
  assert.equal(phoneKey('0096555551234'), '55551234');
  assert.equal(phoneKey('96555551234'), '55551234');
});

const order = (extra) => ({ id: 'o1', orderNumber: 'MD-7', status: 'PENDING', paymentStatus: 'PENDING', refundStatus: null, cancelReason: null, ...extra });

test("the bot's answer comes from the order's state only, so asking twice answers the same", () => {
  const cancelled = answerFor(order({ status: 'CANCELLED', paymentStatus: 'FAILED', cancelReason: 'WHATSAPP_CUSTOMER' }));
  assert.deepEqual(
    [cancelled.result, cancelled.paid, cancelled.cancelledOnWhatsapp, cancelled.message.en],
    ['cancelled', false, true, 'Order MD-7 has been cancelled. Nothing was charged.'],
  );
  assert.deepEqual(answerFor(order({ status: 'CANCELLED', paymentStatus: 'FAILED', cancelReason: 'WHATSAPP_CUSTOMER' })), cancelled);

  const paid = answerFor(order({ status: 'CONFIRMED', paymentStatus: 'PAID' }));
  assert.equal(paid.result, 'already_paid');
  assert.match(paid.message.ar, /مدفوع بالفعل/);

  const late = answerFor(order({ status: 'CANCELLED', paymentStatus: 'PAID', refundStatus: 'NEEDED' }));
  assert.deepEqual([late.result, late.paid, late.refundStatus], ['cancelled', true, 'NEEDED']);
  assert.match(late.message.en, /refund/);

  assert.equal(answerFor(order({ paymentStatus: 'UNPAID' })).result, 'not_cancellable');
});
