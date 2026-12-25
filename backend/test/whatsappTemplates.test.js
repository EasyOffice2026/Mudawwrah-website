/**
 * Order updates as WhatsApp template messages: with the approved templates set, every customer is reached (the
 * website's too, who never wrote to the bot), "on the way" carries the tracking button, and without templates, or
 * when Meta refuses one, the free text goes as before. Calls to Meta are caught here; nothing leaves the machine.
 * Needs TEST_DATABASE_URL pointing at a throwaway database — never the production one: every run wipes the tables
 * it uses.
 *
 *   TEST_DATABASE_URL=postgresql://... node --test test/whatsappTemplates.test.js
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const DB = process.env.TEST_DATABASE_URL;
if (!DB) {
  console.log('whatsappTemplates tests skipped: set TEST_DATABASE_URL to a throwaway database to run them');
  process.exit(0);
}
if (/supabase|pooler|amazonaws/i.test(DB)) throw new Error('TEST_DATABASE_URL must be a throwaway database, never the production one');
process.env.DATABASE_URL = DB;
process.env.DIRECT_URL = DB;
process.env.JWT_SECRET = 'test-secret';
// Made-up credentials: every call to Meta is answered below, never sent.
process.env.WHATSAPP_TOKEN = 'fake-token-for-tests';
process.env.WHATSAPP_PHONE_NUMBER_ID = '100000000000000';
process.env.WHATSAPP_TEMPLATE_ORDER_UPDATE = 'order_update';
process.env.WHATSAPP_TEMPLATE_ON_THE_WAY = 'order_on_the_way';
delete process.env.WHATSAPP_TEMPLATE_DEFAULT_LANG;

const { config } = await import('../src/config.js');
const { prisma } = await import('../src/prisma.js');
const { runWithTenant } = await import('../src/tenantContext.js');
const { notifyStatusChange } = await import('../src/services/whatsapp/notifications.js');

const sent = [];
let refuseTemplates = false;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  if (!String(url).startsWith('https://graph.facebook.com/')) return realFetch(url, options);
  const body = JSON.parse(options.body);
  sent.push(body);
  if (refuseTemplates && body.type === 'template') {
    return new Response(JSON.stringify({ error: { message: 'Template name does not exist in the translation' } }), { status: 400 });
  }
  return new Response(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }), { status: 200 });
};

let tenant;
const WEB_PHONE = '96550000001';
const BOT_PHONE = '96550000002';
const order = (status, phone = WEB_PHONE) => ({ id: '7a1c0000-0000-4000-8000-000000000001', orderNumber: 'AQE20261225-0001', customerPhone: phone, status });
const as = (fn) => runWithTenant(tenant, fn);
const templates = { ...config.whatsapp.templates };

before(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE "Tenant", "User" CASCADE');
  tenant = await prisma.tenant.create({ data: { slug: 'watest', nameEn: 'WA Test', nameAr: 'اختبار' } });
  // A customer who chose English with the bot. The website customer (WEB_PHONE) never wrote, so has no session.
  await prisma.whatsappSession.create({ data: { tenantId: tenant.id, phone: BOT_PHONE, lang: 'en' } });
});
beforeEach(() => {
  sent.length = 0;
  refuseTemplates = false;
  Object.assign(config.whatsapp.templates, templates);
});
after(async () => {
  globalThis.fetch = realFetch;
  await prisma.$disconnect();
});

test('a website customer gets the "order update" template, in Arabic by default', async () => {
  await as(() => notifyStatusChange(order('CONFIRMED')));
  assert.equal(sent.length, 1);
  const [message] = sent;
  assert.equal(message.to, WEB_PHONE);
  assert.equal(message.type, 'template');
  assert.equal(message.template.name, 'order_update');
  assert.deepEqual(message.template.language, { code: 'ar' });
  assert.deepEqual(message.template.components, [
    { type: 'body', parameters: [{ type: 'text', text: 'AQE20261225-0001' }, { type: 'text', text: 'تم تأكيده' }] },
  ]);
  const logged = await prisma.whatsappMessage.findFirst({ where: { phone: WEB_PHONE }, orderBy: { createdAt: 'desc' } });
  assert.match(logged.body, /^\[template order_update\] AQE20261225-0001 \| تم تأكيده$/, 'the inbox log says which template went');
});

test('"on the way" carries the button to follow the driver: its {{1}} is the order id', async () => {
  await as(() => notifyStatusChange(order('OUT_FOR_DELIVERY')));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].template.name, 'order_on_the_way');
  assert.deepEqual(sent[0].template.components, [
    { type: 'body', parameters: [{ type: 'text', text: 'AQE20261225-0001' }] },
    { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '7a1c0000-0000-4000-8000-000000000001' }] },
  ]);
});

test("a customer who chose English with the bot gets it in English; every status has its words", async () => {
  for (const status of ['CONFIRMED', 'PREPARING', 'READY', 'REACHED', 'CANCELLED']) {
    sent.length = 0;
    await as(() => notifyStatusChange(order(status, BOT_PHONE)));
    assert.equal(sent.length, 1, status);
    assert.deepEqual(sent[0].template.language, { code: 'en' }, status);
    const words = sent[0].template.components[0].parameters[1].text;
    assert.ok(words && !/\n/.test(words), `${status}: "${words}"`);
  }
});

test('delivered: the template, then the rating question as before', async () => {
  await as(() => notifyStatusChange(order('DELIVERED', BOT_PHONE)));
  assert.deepEqual(sent.map((m) => m.type), ['template', 'interactive']);
  assert.equal(sent[0].template.components[0].parameters[1].text, 'delivered. Enjoy your meal');
});

test('without templates, the free text goes as before', async () => {
  Object.assign(config.whatsapp.templates, { orderUpdate: '', onTheWay: '' });
  await as(() => notifyStatusChange(order('OUT_FOR_DELIVERY', BOT_PHONE)));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'text');
  assert.equal(sent[0].text.body, 'Order AQE20261225-0001 is out for delivery 🛵');
});

test('only "on the way" set: other statuses still go as free text', async () => {
  Object.assign(config.whatsapp.templates, { orderUpdate: '' });
  await as(() => notifyStatusChange(order('READY', BOT_PHONE)));
  assert.deepEqual(sent.map((m) => m.type), ['text']);
});

test('when Meta refuses the template (wrong name, not approved yet), the free text still goes', async () => {
  refuseTemplates = true;
  await as(() => notifyStatusChange(order('PREPARING', BOT_PHONE)));
  assert.deepEqual(sent.map((m) => m.type), ['template', 'text']);
  assert.equal(sent[1].text.body, 'Order AQE20261225-0001 is being prepared 👨‍🍳');
});

test('a status with no message (waiting for the branch) sends nothing', async () => {
  await as(() => notifyStatusChange(order('PENDING')));
  assert.equal(sent.length, 0);
});
