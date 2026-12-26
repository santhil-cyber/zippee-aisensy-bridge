process.chdir(process.env.CHATBOT_PREVIEW_THEME_DIR || require('node:path').resolve(__dirname, '..', '..'));
const { chromium } = require('playwright-core'),
  { Liquid } = require('liquidjs'),
  fs = require('fs'),
  assert = require('assert/strict');
(async () => {
  const engine = new Liquid({ root: 'snippets', extname: '.liquid' });
  engine.registerFilter('handleize', (v) => v.toLowerCase().replaceAll(' ', '-'));
  const products = ['Tandoori Chaap', 'Korean BBQ Chaap'].map((title, i) => ({
    title,
    handle: title.toLowerCase().replaceAll(' ', '-'),
    url: '/products/' + i,
    variants: [
      { title: 'Single', price: 25000, id: 100 + i, available: true },
      { title: 'Double', price: 45000, id: 200 + i, available: true },
    ],
  }));
  const renderWidget = (product, role = 'unpublished') =>
    engine.renderFile('chatbot-widget', {
      theme: { role },
      preview_api: 'https://local.test/api',
      settings: { chatbot_api_url: 'https://local.test/api' },
      collections: { all: { products } },
      product,
    });
  assert.equal((await renderWidget(undefined, 'main')).trim(), '');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const product of [undefined, products[0]]) {
      const html = await renderWidget(product);
      const pageStyle = product ? '* { font-family: LowballNeueLight, Arial, sans-serif; }' : '';
      for (const width of [360, 390, 1280]) {
        const page = await browser.newPage({ viewport: { width, height: 800 } });
        page.setDefaultTimeout(5000);
        let errors = [],
          adds = [],
          calls = [],
          fail = false;
        page.on('pageerror', (e) => {
          errors.push(e);
          console.log(e);
        });
        await page.route('**/*', (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === '/')
            return route.fulfill({
              contentType: 'text/html',
              body:
                '<meta charset=utf-8><style>' +
                fs.readFileSync('assets/chatbot-widget.css') +
                pageStyle +
                '</style>' +
                html +
                '<script>window.Shopflo={refreshCart(){window.refreshed=true}}</script><script>' +
                fs.readFileSync('assets/chatbot-widget.js') +
                '</script>',
            });
          if (path === '/cart.js') return route.fulfill({ json: { items: [] } });
          if (path === '/cart/add.js') {
            adds.push(route.request().postDataJSON());
            return route.fulfill({ status: fail ? 422 : 200, json: { items: [{}] } });
          }
          if (path === '/api/chat') {
            const { message, history, context } = route.request().postDataJSON();
            calls.push(context);
            const mod = require('../api/lib/chatbot-shopping');
            return route.fulfill({
              json: mod.formatAnswer(
                { intent: 'shop', reply: 'Try **Tandoori Chaap** for a smoky bite.', products: products.map((p) => p.handle) },
                message,
                history,
                mod.contextFor(context),
              ),
            });
          }
          if (path === '/api/chatbot-order-lookup')
            return route.fulfill({
              json: { orderNumber: 'PPY12345', statusText: 'Test confirmed', trackingUrl: 'javascript:bad' },
            });
          return route.abort();
        });
        await page.goto('https://local.test/');
        const click = (s) => page.locator(s).first().click();
        await click('.pp-chatbot__launcher');
        for (const selector of [
          '.pp-chatbot__welcome-text',
          '.pp-chatbot__tab',
          '.pp-chatbot__prompt-row',
          '.pp-chatbot__hint a',
        ]) {
          assert.match(
            await page
              .locator(selector)
              .first()
              .evaluate((node) => getComputedStyle(node).fontFamily),
            /^Montserrat/,
          );
        }
        await page.addStyleTag({
          content: `@font-face { font-family: Montserrat; font-weight: 500;
            src: url(data:font/woff;base64,${fs.readFileSync(require.resolve('@fontsource/montserrat/files/montserrat-latin-500-normal.woff'), 'base64')}); }
            ${product ? '.pp-chatbot__welcome { scrollbar-gutter: stable; }' : ''}`,
        });
        await page.evaluate(() => document.fonts.load('500 13px Montserrat'));
        const heights = await page.locator('.pp-chatbot__prompt-row').evaluateAll((nodes) =>
          nodes.slice(-5).map((node) => node.offsetHeight),
        );
        assert.deepEqual(heights, Array(5).fill(52));
        assert.equal(await page.getByText('Under ₹500').count(), 0);
        await page.getByRole('button', { name: 'Help me choose' }).click();
        await page.locator('.pp-chatbot__pick').last().waitFor();
        assert.equal(await page.locator('.pp-chatbot__pick').count(), 2);
        assert.equal(calls[0].viewing, product?.handle);
        assert.equal(adds.length, 0);
        assert(await page.locator('.pp-chatbot__messages').evaluate((e) => e.scrollWidth <= e.clientWidth));
        await page.locator('select').first().selectOption('200');
        await page.locator('input[type=number]').first().fill('2');
        await click('.pp-chatbot__purchase button');
        await page.waitForFunction(() => window.refreshed);
        assert.deepEqual(adds[0].items, [{ id: 200, quantity: 2 }]);
        fail = true;
        await click('.pp-chatbot__purchase button');
        await page.getByText('Couldn’t add', { exact: false }).waitFor();
        await page.reload();
        await click('.pp-chatbot__launcher');
        assert.equal(await page.locator('.pp-chatbot__entry').count(), 2);
        await page.fill('[name=message]', 'I have a soy allergy');
        await click('.pp-chatbot__send');
        await page.getByText('All our listed foods', { exact: false }).waitFor();
        assert.equal(await page.locator('.pp-chatbot__pick').count(), 0);
        assert.equal(await page.evaluate(() => sessionStorage.getItem('pp-chat-v2')), '{"avoidSales":true}');
        await page.reload();
        await click('.pp-chatbot__launcher');
        await page.getByRole('button', { name: 'Help me choose' }).click();
        await page.getByText('All our listed foods', { exact: false }).waitFor();
        assert.equal(calls.at(-1).avoidSales, true);
        await click('[data-tab=track]');
        await page.locator('[name=orderNumber]:focus').waitFor();
        await page.fill('[name=orderNumber]', 'PPY12345');
        await page.fill('[name=contact]', 'demo@example.test');
        await click('.pp-chatbot__track-form button');
        await page.getByText('Test confirmed', { exact: false }).waitFor();
        assert.equal(await page.locator('.pp-chatbot__tracking-result a').count(), 0);
        await click('.pp-chatbot__new-chat');
        assert.equal(await page.locator('.pp-chatbot__entry').count(), 0);
        await page.keyboard.press('Escape');
        assert(await page.locator('.pp-chatbot__panel').isHidden());
        assert.deepEqual(errors, []);
        console.log('Passed', product ? 'product' : 'homepage', width);
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
