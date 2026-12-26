# Protein GPT local checks

The backend in this checkout uses OpenRouter with a curated food catalog and Shopify storefront context. The separate website-support-chatbot worktree and its embedding preview use a different backend. Use the local storefront runner to exercise these handlers without writing to Shopify.

## Local storefront

From the bridge root, use Node 22 or newer and run:

```sh
npm ci
npm ci --prefix scripts/local-storefront
npm start --prefix scripts/local-storefront
```

The theme defaults to the parent of the bridge checkout. For another location set CHATBOT_PREVIEW_THEME_DIR to its absolute path. Open http://127.0.0.1:9292/ or /demo for the test tools. The preview reads public pages without forwarding cookies, removes store scripts and forms' actions, and renders the local chatbot snippet. Only demo cart operations and fictional tracking records are supported. Use PPY12345 with demo@example.test. Refresh the snapshot by restarting the local server.

Only the optional OpenRouter key is read from .env.local. The runner tries free routes and labels simulated replies when no free provider is available. The local rate limit stub and fictional order handlers are for loopback use only. Do not expose this server through a public tunnel.

## Offline verification

Run from the bridge directory. The browser test needs Chrome installed. It renders the theme snippet with LiquidJS and intercepts all page requests. No production credentials are needed.

```sh
node --test test/chatbot*.test.js
deps=$(mktemp -d)
npm install --prefix "$deps" --no-audit --no-fund playwright-core liquidjs @fontsource/montserrat@4.5.14
CHATBOT_PREVIEW_THEME_DIR="$PWD/.." NODE_PATH="$deps/node_modules" node test/chatbot-browser.cjs
```

The tests use simulated model, order and cart data. They check filtering, tracking privacy, browser interactions and response handling. They cannot establish live model accuracy, performance or conversion rates.

## Runtime details

- POST /api/chat takes message, optional history and optional context with viewing, previous, cart and available. Available entries are approved keys with minimum prices in paise. The model can select up to two keys. The server supplies nutrition and approved page links. The theme owns product URLs, images, variant IDs and cart actions. Keep the store in INR for this integration.
- The widget uses the first 50 products from the online store all collection at page render. Compare actual handles and normalized titles to the food keys before enabling. Refresh the page to refresh catalog data. Shopify checks cart quantities and stock on submission. Region filtering uses the existing theme helper.
- Review api/lib/chatbot-foods.json against pack labels when products change. Nutrition uses per-pack values. The Plain Chaap pair shows the 250 g basis. Combo contents, policy summaries and page paths are in api/lib/chatbot-shopping.js. These require manual updates. Check refund and bundle paths against published pages.
- POST /api/chatbot-order-lookup requires orderNumber and contact. GET is health-only. Replace any legacy query-only clients before rollout. Verify Shopify order names use the PPY prefix. EasyEcom is optional and uses existing API key and JWT settings.
- Configure OPENROUTER_API_KEY, optional OPENROUTER_MODEL ending in :free (other values fall back to the default free model), SHOPIFY_STORE_DOMAIN and SHOPIFY_ADMIN_TOKEN on the server. Both endpoints require writable Upstash REST credentials via UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN or corresponding KV_REST_API variables. Fixed per-minute limits are 30 chat and 10 tracking attempts per client IP. Use a trusted proxy that sets client IP headers. Set CHAT_ALLOWED_ORIGINS to exact additional origins if needed.
- Shopify analytics events prefixed pp_chat_ cover recommendations, clicks, cart adds, failures, feedback and support handoffs. A listening pixel and checkout attribution are separate setup. No chat content or tracking identifiers are sent in these events.
- Before rollout, verify Hindi, Hinglish and English answers against the current catalog, review stock and sold-out variants by region, exercise Shopflo in a development store, confirm source links and test tracking with a designated test order. A blank Chatbot API URL disables the widget. Do not connect the updated theme to the legacy tracking handler.
