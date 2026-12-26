'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { contextFor, formatAnswer, catalog, answerStoreQuestion } = require('../api/lib/chatbot-shopping');
const axios = require('axios');

const spicy = 'tandoori-chaap';
const cheese = 'spinach-cheese-cutlet';
const inventory = contextFor({
  available: [
    { key: spicy, price: 30000 },
    { key: cheese, price: 50000 },
  ],
});
function answer(message, products, context = inventory, history = []) {
  return formatAnswer({ intent: 'shop', reply: 'Suggested items', products }, message, history, context);
}

for (const [key, food] of Object.entries(catalog)) {
  test('Shopping for ' + key + ' shows the correct serving and allergen information', () => {
    const context = contextFor({ available: [{ key, price: 20000 }] });
    const result = answer('Show me buying options for ' + key, [key, key], context);
    assert.equal(result.products.length, 1);
    assert.equal(result.products[0].grams, food.grams);
    assert.ok(result.products[0].allergens.includes('Soy'));
    assert.ok(result.products[0].protein > 0 && result.products[0].kcal > 0);
  });
  test('Do you have ' + key + '? Never sell unavailable items', () => {
    const result = answer('Is ' + key + ' in stock?', [key], contextFor({ available: [] }));
    assert.deepEqual(result.products, []);
    assert.equal(result.sources[0].url, '/collections/all');
  });
}

for (const message of [
  'I have a soy allergy',
  'I have celiac disease',
  'I am allergic to nuts',
  'Refund my order',
  'My parcel arrived damaged',
  'The order came thawed',
  'I got a wrong item',
  'I need support',
  'I have a complaint',
  'मेरी डिलीवरी खराब है',
  'रिफंड चाहिए',
  'मुझे दूध से एलर्जी है',
  'I am pregnant',
  'Can I eat this with diabetes?',
  'Cancel my order',
  'Mujhe refund chahiye',
  'Order not received',
]) {
  test(message, () => {
    const result = answer(message, [spicy]);
    assert.equal(result.sensitive, true);
    assert.deepEqual(result.products, []);
  });
}
for (const message of [
  'under ₹500',
  'less than 500',
  'below Rs. 500',
  '₹500 से कम',
  '500 se kam',
  'within ₹400',
  'budget of 300',
  'Mujhe under 400 dikhao',
  'budget 450',
]) {
  test('Budget filter ' + message, () => {
    assert.deepEqual(
      answer(message, [cheese, spicy]).products.map((p) => p.key),
      [spicy],
    );
  });
}
for (const message of [
  'I am vegan',
  'no dairy please',
  'dairy free',
  'dairy-free snacks',
  'बिना दूध',
  'Mujhe vegan chahiye',
]) {
  test(message + ' followed by what else?', () => {
    assert.deepEqual(
      answer('What else?', [cheese, spicy], inventory, [{ role: 'user', content: message }]).products.map(
        (p) => p.key,
      ),
      [spicy],
    );
  });
}
test('Combo totals and exclusions', () => {
  assert.equal(catalog['protein-bundle'].protein, 205);
  assert.equal(catalog['protein-bundle'].kcal, 1958);
  assert.equal(catalog['chaap-lover-combo'].protein, 71);
  assert.ok(catalog['chaap-lover-combo'].allergens.includes('Cashew'));
  assert.equal(catalog['vegan-bundle'].allergens.includes('Dairy'), false);
  assert.equal(catalog['plain-chaap-pack-of-2'].grams, 250);
});
test('Unknown product, URLs, context and prices are dropped', () => {
  const context = contextFor({
    available: [{ key: spicy, price: -1 }],
    cart: ['customer@example.com'],
    viewing: 'fake',
  });
  assert.deepEqual(context.cart, []);
  assert.equal(context.viewing, undefined);
  assert.deepEqual(context.available, {});
  const result = formatAnswer(
    { intent: 'shop', reply: 'Hi', products: ['__proto__', 'gift-bag'], page: 'https://other.test' },
    'help',
    [],
    context,
  );
  assert.deepEqual(result.products, []);
  assert.equal(result.sources[0].url, '/collections/all');
});
test('Provider response never controls nutrition, URLs or the number of cards', async (t) => {
  t.mock.method(axios, 'post', async (_, body) => {
    assert.equal(body.messages[0].role, 'system');
    assert.ok(!JSON.stringify(body).includes('private@test.example'));
    return {
      data: {
        choices: [
          {
            message: {
              content: JSON.stringify({
                intent: 'shop',
                reply: 'Compare',
                products: [spicy, cheese, 'beetroot-kebab'],
                protein: 1000,
                page: 'javascript:bad',
              }),
            },
          },
        ],
      },
    };
  });
  const result = await answerStoreQuestion('Compare these', [], { cart: ['private@test.example'] });
  assert.equal(result.products.length, 2);
  assert.equal(result.products[0].protein, 38);
  assert.deepEqual(result.sources, []);
});
test('Malformed model reply fails safely', async (t) => {
  t.mock.method(axios, 'post', async () => ({ data: { choices: [{ message: { content: 'invalid' } }] } }));
  await assert.rejects(answerStoreQuestion('How to cook?', []));
});

test('No sales after allergy disclosure even if the provider suggests a product', () => {
  const response = answer('Anything else?', [spicy], contextFor({ avoidSales: true }));
  assert.equal(response.products.length, 0);
  assert.match(response.reply, /soy/);
});

test('A calorie request is not a price filter', () => {
  const response = answer('under 350 calories', [cheese]);
  assert.equal(response.products.length, 1);
});

test('No recommendation when a budget cannot be verified', () => {
  assert.equal(answer('under ₹500', [spicy], contextFor({})).products.length, 0);
});

test('A request for delivery options links to the shipping policy', () => {
  assert.equal(answer('Do you deliver to Jaipur?', []).sources[0].url, '/pages/shipping-policy');
});

test('Stale recurring offers cannot surface through chat or links', async (t) => {
  const offer = 'Subscribe for ₹2,200 at /pages/subscriptions';
  t.mock.method(axios, 'post', async (_, body) => {
    assert.ok(!JSON.stringify(body.messages).includes(offer));
    assert.ok(!body.messages[0].content.includes('/pages/subscriptions'));
    const content = JSON.stringify({ reply: offer, page: 'subscription', products: [spicy] });
    return { data: { choices: [{ message: { content } }] } };
  });
  const result = await answerStoreQuestion('Can I subscribe?', [{ role: 'assistant', content: offer }]);
  assert.match(result.reply, /only offer one-time purchases/);
  assert.deepEqual(result.sources, []);
  assert.deepEqual(result.products, []);
});

test('Weekly meal prep still supports one-time bundles', () => {
  const result = answer('Meal prep for the week', ['protein-bundle'], contextFor({}));
  assert.equal(result.products[0].key, 'protein-bundle');
});

test('Delivery questions use the four-city policy and conditional express delivery', async (t) => {
  t.mock.method(axios, 'post', async (_, body) => {
    const instructions = body.messages[0].content;
    assert.match(instructions, /Delhi NCR, Mumbai, Bangalore and Hyderabad/);
    assert.match(instructions, /3 PM IST in Delhi NCR, Mumbai, Bangalore and Hyderabad/);
    assert.match(instructions, /Jaipur is outside our delivery area/);
    assert.doesNotMatch(instructions, /1 PM IST in Jaipur/);
    assert.match(instructions, /Two-hour delivery is available only when offered at checkout/);
    return { data: { choices: [{ message: { content: '{"reply":"Check your PIN code at checkout."}' } }] } };
  });
  for (const question of ['Delivery in Hyderabad?', 'Which cities do you serve?', 'हैदराबाद में डिलीवरी है?']) {
    const answer = await answerStoreQuestion(question, []);
    assert.equal(answer.sources[0].url, '/pages/shipping-policy');
  }
});

for (const intent of ['answer', 'clarify', undefined]) {
  test('No sales links or cards for intent ' + intent, () => {
    const reply = 'The full pack has 38 g of protein.';
    const result = formatAnswer(
      { intent, reply, products: [spicy, cheese], page: 'shop' },
      'How much protein is in it?', [], inventory,
    );
    assert.equal(result.reply, reply);
    assert.deepEqual(result.products, []);
    assert.deepEqual(result.sources, []);
  });
}

test('A filtered recommendation explains the remaining option', () => {
  const result = answer('Show me snacks under ₹400', [cheese, spicy]);
  assert.match(result.reply, /Tandoori Chaap.*38 g.*200 g/);
  assert.deepEqual(result.sources, []);
});

test('Display names resolve to available products and keep the explanation', () => {
  const result = answer('Spicy snack please', ['Tandoori Chaap']);
  assert.equal(result.products[0].key, spicy);
  assert.equal(result.reply, 'Suggested items');
  const ghee = contextFor({ available: [{ key: 'ghee-roast-chaap', price: 30000 }] });
  assert.equal(answer('Show me ghee roast', ['Southern Ghee Roast Chaap'], ghee).products[0].key, 'ghee-roast-chaap');
});

test('Rejected picks explain the constraint without asking for different preferences', () => {
  assert.match(answer('under ₹300', [spicy]).reply, /budget/);
  assert.match(answer('no dairy', [cheese]).reply, /contains dairy/);
  assert.match(answer('Show me Tandoori', [spicy], contextFor({ available: [] })).reply, /Tandoori Chaap/);
  const result = answer('vegan snack', ['unknown', cheese, spicy]);
  assert.deepEqual(result.products.map(p => p.key), [spicy]);
  assert.doesNotMatch(result.reply, /different preference|verify an available match/);
});

test('Jaipur delivery is unavailable without calling a model', async (t) => {
  t.mock.method(axios, 'post', () => assert.fail('Unexpected request'));
  const result = await answerStoreQuestion('Do you deliver to Jaipur?', []);
  assert.match(result.reply, /outside our delivery area/);
  assert.deepEqual(result.products, []);
});

test('A stale paid model setting cannot enable paid routing', async (t) => {
  const previous = process.env.OPENROUTER_MODEL;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENROUTER_MODEL;
    else process.env.OPENROUTER_MODEL = previous;
  });
  process.env.OPENROUTER_MODEL = 'example/paid';
  t.mock.method(axios, 'post', async (_, body) => {
    assert.ok(body.model.endsWith(':free'));
    assert.deepEqual(body.provider.max_price, { prompt: 0, completion: 0, request: 0 });
    return { data: { choices: [{ message: { content: '{"reply":"Hello"}' } }] } };
  });
  await answerStoreQuestion('How do I cook this?', []);
});
