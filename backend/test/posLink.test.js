import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPosOrder, nextStatus, posPhone } from '../src/services/posService.js';

const order = {
  id: '0b6c3a52-7a43-4d8e-9a39-2f1c0e1e4d11',
  orderNumber: 'JAH20261207-0001',
  orderType: 'DELIVERY',
  customerName: 'Sara',
  customerPhone: '96550000000',
  area: 'Jahra',
  block: '4',
  street: 'Street 10',
  building: '12',
  notes: 'ring the bell',
  paymentStatus: 'PAID',
  paymentRef: 'chg_TS0123',
  branch: { nameEn: 'Al Jahra', posBranchId: 'pos-branch-1' },
  items: [{ menuItemId: 'm1', nameEn: 'Chicken Mdawra', quantity: 2, customizations: [{ id: 'c1' }, { id: 'c2' }] }],
};
const items = new Map([['m1', 'pos-item-1']]);
const options = new Map([['c1', 'pos-mod-1'], ['c2', 'pos-mod-2']]);

test('a paid delivery order goes to its POS branch with POS items and modifiers, paid by Website', () => {
  const payload = buildPosOrder(order, items, options);
  assert.equal(payload.id, order.id);
  assert.equal(payload.branchId, 'pos-branch-1');
  assert.equal(payload.type, 'delivery');
  assert.equal(payload.reference, 'JAH20261207-0001');
  assert.match(payload.address, /Jahra, Block 4, Street 10, 12/);
  assert.deepEqual(payload.lines, [{ itemId: 'pos-item-1', quantity: 2, modifierIds: ['pos-mod-1', 'pos-mod-2'] }]);
  assert.deepEqual(payload.payment, { method: 'website', reference: 'chg_TS0123' });
  // No price is sent: the POS prices every order itself.
  assert.equal(JSON.stringify(payload).includes('price'), false);
});

test('an unpaid pickup order has no payment and no address', () => {
  const payload = buildPosOrder({ ...order, orderType: 'PICKUP', paymentStatus: 'PENDING' }, items, options);
  assert.equal(payload.type, 'takeaway');
  assert.equal(payload.payment, undefined);
  assert.equal(payload.address, undefined);
});

test('an item that is not on the POS menu, or a branch with no POS branch, is refused', () => {
  assert.throws(() => buildPosOrder(order, new Map(), options), /Not on the POS menu: Chicken Mdawra/);
  assert.throws(() => buildPosOrder({ ...order, branch: { nameEn: 'Al Jahra' } }, items, options), /No POS branch mapped/);
});

test('POS kitchen progress becomes the website status', () => {
  assert.equal(nextStatus(order, { status: 'received' }), 'CONFIRMED');
  assert.equal(nextStatus(order, { status: 'preparing' }), 'PREPARING');
  assert.equal(nextStatus(order, { status: 'ready' }), 'READY');
  assert.equal(nextStatus(order, { status: 'done', paid: true }), 'READY');
  assert.equal(nextStatus({ orderType: 'PICKUP' }, { status: 'done', paid: true }), 'DELIVERED');
  assert.equal(nextStatus(order, { status: 'cancelled' }), 'CANCELLED');
});

test('phones go to the POS in international form', () => {
  assert.equal(posPhone('51414302'), '+96551414302');
  assert.equal(posPhone('96551414302'), '+96551414302');
  assert.equal(posPhone('+965 5141 4302'), '+96551414302');
  assert.equal(posPhone('0096551414302'), '+96551414302');
  assert.equal(posPhone(''), undefined);
});

test('the delivery fee goes to the POS as the delivery charge; pickup has none', () => {
  assert.equal(buildPosOrder({ ...order, deliveryFee: '0.5' }, items, options).deliveryCharge, '0.500');
  assert.equal(buildPosOrder({ ...order, deliveryFee: '0' }, items, options).deliveryCharge, undefined);
  const pickup = { ...order, orderType: 'PICKUP', deliveryFee: '0.5', paymentStatus: 'UNPAID' };
  assert.equal(buildPosOrder(pickup, items, options).deliveryCharge, undefined);
});
