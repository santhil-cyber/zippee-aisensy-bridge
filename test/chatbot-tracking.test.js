'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const rates = require('../api/lib/chatbot-rate-limit');
const shop = require('../api/lib/shopify');
const courier = require('../api/lib/easyecom');
let calls, limited, order;
rates.checkOrderRateLimit = async () => ({ success: !limited, reset: Date.now() + 10000 });
shop.findOrder = async (number, options) => {
  assert.equal(options.checkoutOnly, true);
  assert.equal(number, 'PPY12345');
  return order;
};
courier.getEasyEcomOrder = async () => {
  calls++;
  return { status: 'undelivered', trackingUrl: 'javascript:alert()' };
};
const handler = require('../api/chatbot-order-lookup');
test.beforeEach(() => {
  calls = 0;
  limited = false;
  order = {
    orderId: '#PPY12345',
    email: 'test@example.test',
    customerPhones: ['9000000000'],
    customerName: 'Private',
  };
});
async function run(body, method = 'POST') {
  const res = {
    setHeader() {},
    status(code) {
      this.code = code;
      return this;
    },
    json(data) {
      this.data = data;
    },
  };
  await handler({ body, method, headers: {}, query: { q: 'PPY12345' } }, res);
  return res;
}
for (const contact of ['test@example.test', 'TEST@example.test', '+91 90000 00000', '9000000000']) {
  test('Verified tracking via ' + contact, async () => {
    const result = await run({ orderNumber: '12345', contact });
    assert.equal(result.code, 200);
    assert.equal(calls, 1);
    assert.notEqual(result.data.status, 'DELIVERED');
    assert.equal(result.data.trackingUrl, null);
    assert.doesNotMatch(JSON.stringify(result.data), /Private|9000000000|example/);
  });
}
for (const contact of ['other@example.test', '9111111111', '', 'abc9000000000']) {
  test('Unverified contact ' + contact, async () => {
    const result = await run({ orderNumber: 'PPY12345', contact });
    assert.ok([400, 404].includes(result.code));
    assert.equal(calls, 0);
    assert.equal(result.data.orderNumber, undefined);
  });
}
test('Legacy GET and single-identifier requests never disclose an order', async () => {
  assert.equal((await run({}, 'GET')).data.orderNumber, undefined);
  assert.equal((await run({ order_id: 'PPY12345' })).code, 400);
  assert.equal(calls, 0);
});
test('Wrong Shopify match and missing order have identical errors', async () => {
  const body = { orderNumber: '#PPY12345', contact: order.email };
  order.orderId = '#PPY123456';
  const wrong = await run(body);
  order = null;
  assert.deepEqual((await run(body)).data, wrong.data);
  assert.equal(wrong.code, 404);
  assert.equal(calls, 0);
});
test('Throttled request skips courier', async () => {
  limited = true;
  assert.equal((await run({ orderNumber: 'PPY12345', contact: order.email })).code, 429);
  assert.equal(calls, 0);
});
