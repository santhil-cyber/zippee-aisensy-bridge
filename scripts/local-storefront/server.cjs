const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http");
const theme = path.resolve(
  process.env.CHATBOT_PREVIEW_THEME_DIR || path.join(__dirname, "../../.."),
);
const bridge = path.resolve(__dirname, "../..");
const load = require("node:module").createRequire(bridge + "/package.json");
const { Liquid } = require("liquidjs");
const engine = new Liquid({ root: theme + "/snippets", extname: ".liquid" });
engine.registerFilter("handleize", (x) =>
  x.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
);
engine.registerFilter("asset_url", (x) => "/assets/" + x);
engine.registerFilter("image_url", (x) => x);
const foods = load("./api/lib/chatbot-foods.json");
const products = Object.entries(foods).map(([handle, f], i) => ({
  handle,
  title: f.name,
  url: "/products/" + handle,
  variants: [
    {
      available: true,
      id: 100 + i,
      price: (249 + i * 10) * 100,
      title: "Single",
    },
    {
      available: true,
      id: 200 + i,
      price: (450 + i * 20) * 100,
      title: "Double",
    },
  ],
}));
const stub = (name, exports) => {
  const filename = load.resolve("./api/lib/" + name);
  require.cache[filename] = { filename, loaded: true, exports };
};
stub("shopify", {
  findOrder: async (id) =>
    id === "PPY12345"
      ? {
          orderId: id,
          customerEmail: "demo@example.test",
          fulfillments: [{ shipmentStatus: "out_for_delivery" }],
        }
      : null,
});
stub("easyecom", { getEasyEcomOrder: async () => null });
const allow = async () => ({ success: true });
stub("chatbot-rate-limit", {
  checkChatRateLimit: allow,
  checkOrderRateLimit: allow,
});
function answer({ message, context }) {
  const q = message.toLowerCase();
  let keys = Object.keys(foods),
    matches = keys.filter((k) =>
      k.split("-").some((w) => w.length > 3 && q.includes(w)),
    );
  const exact = keys.filter(
    (k) =>
      q.includes(foods[k].name.toLowerCase()) ||
      q.includes(k.split("-").slice(0, 2).join(" ")),
  );
  if (exact.length) matches = exact;
  if (/cook|tawa|air fry/.test(q))
    return {
      reply:
        "For cutlets, brown both sides on a medium tawa with a little oil. Follow the pack instructions for your product.",
    };
  if (/stor|freez|opened/.test(q))
    return {
      reply:
        "Reseal the opened pack and keep uncooked products frozen. Check the pack for storage instructions.",
    };
  if (/deliver|shipping|offer/.test(q))
    return {
      reply:
        "We serve select PIN codes in Delhi NCR, Mumbai, Bangalore and Hyderabad. Check eligibility and offers at checkout.",
      page: "shipping",
    };
  if (/refund|cancel|damag|return/.test(q))
    return {
      reply:
        "For damaged or incorrect items, contact support within 24 hours with photos of the item and packaging. No changes are made in this demo.",
      page: "refund",
    };
  if (/other|alternative/.test(q))
    keys = keys.filter((k) => !context.previous.includes(k));
  if (/compare/.test(q) && context.previous.length) matches = context.previous;
  if (context.viewing && /this product/.test(q)) matches = [context.viewing];
  if (matches.length && /ingredients|protein|this product|compare/.test(q))
    return {
      reply: matches
        .slice(0, 2)
        .map(
          (k) =>
            foods[k].name +
            " has " +
            foods[k].protein +
            " g protein per " +
            foods[k].grams +
            " g. " +
            (/ingredients/.test(q) ? foods[k].ingredients : ""),
        )
        .join(" "),
    };
  if (matches.length) keys = matches;
  else if (/spicy|snack|choose/.test(q))
    keys = ["tandoori-chaap", "korean-bbq-chaap", ...keys];
  if (/protein/.test(q))
    keys.sort((a, b) => foods[b].protein - foods[a].protein);
  if (
    !matches.length &&
    !/choose|snack|protein|allerg|shop|recommend|other|alternative|under|vegan|suggest|spicy|budget|options|show|compare/.test(
      q,
    )
  )
    return {
      reply:
        "This offline demo supports product comparisons, delivery, cooking, storage and order tracking. Try “Show me snacks under ₹350”.",
    };
  return {
    intent: "shop",
    products: keys,
    reply:
      "Here are two options from the demo catalog. Select a pack to try the local cart.",
  };
}
const axios = load("axios");
const post = axios.post.bind(axios);
const env = fs.existsSync(bridge + "/.env.local")
  ? require("node:util").parseEnv(
      fs.readFileSync(bridge + "/.env.local", "utf8"),
    )
  : {};
process.env.OPENROUTER_API_KEY = (
  process.env.OPENROUTER_API_KEY ||
  env.OPENROUTER_API_KEY ||
  ""
).trim();
let nextTry = 0;
axios.post = async (url, body, options) => {
  if (url !== "https://openrouter.ai/api/v1/chat/completions")
    throw Error("Unexpected endpoint");
  const prices = body.provider?.max_price;
  if (
    !body.model.endsWith(":free") ||
    !["prompt", "completion", "request"].every((k) => prices?.[k] === 0)
  )
    throw Error("Only free calls allowed");
  if (process.env.OPENROUTER_API_KEY && Date.now() >= nextTry) {
    for (const model of [
      "google/gemma-4-26b-a4b-it:free",
      "google/gemma-4-31b-it:free",
    ]) {
      try {
        const r = await post(
          url,
          { ...body, model },
          { ...options, maxRedirects: 0, timeout: 6500 },
        );
        const content = r.data.choices[0].message.content;
        if (r.data.usage?.cost !== 0) throw Error("Cost not confirmed");
        const reply = JSON.parse(content);
        if (typeof reply.reply !== "string") throw Error("Invalid reply");
        console.log("Free response", model, "cost", r.data.usage.cost);
        return r;
      } catch (e) {
        console.log(
          "Free provider unavailable",
          model,
          e.response?.status || e.name,
        );
        if (e.response?.status !== 429 && e.response?.status !== 404) break;
      }
    }
    nextTry = Date.now() + 60000;
  }
  const local = answer(JSON.parse(body.messages.at(-1).content));
  return {
    data: {
      choices: [{ message: { content: JSON.stringify(local) } }],
      fallback: true,
    },
  };
};
const shopping = load("./api/lib/chatbot-shopping");
const original = shopping.answerStoreQuestion;
const { AsyncLocalStorage } = require("node:async_hooks");
const source = new AsyncLocalStorage();
const transport = axios.post;
axios.post = async (...args) => {
  const r = await transport(...args);
  source.getStore().offline = r.data.fallback === true;
  return r;
};
shopping.answerStoreQuestion = (...args) =>
  source.run({}, async () => {
    const result = await original(...args);
    if (source.getStore().offline)
      result.reply = "[Offline demo] " + result.reply;
    return result;
  });
require(bridge + "/scripts/preview-chatbot.js");
const assets = [
  "protein-gpt-mascot.gif",
  "protein-gpt-mascot.png",
  "protein-gpt-logo.png",
  "chatbot-widget.js",
  "chatbot-widget.css",
  "Montserrat.woff",
];
const { snapshot, allowed } = require("./snapshot.cjs");
const cart = new Map();
const items = () =>
  Array.from(cart, ([id, quantity]) => {
    const p = products[id % 100];
    return {
      id,
      quantity,
      handle: p.handle,
      title: p.title,
      price: p.variants.find((v) => v.id === id).price,
    };
  });
http
  .createServer(async (req, res) => {
    try {
      if (!["127.0.0.1:9292", "localhost:9292"].includes(req.headers.host))
        return res.writeHead(403).end();
      const u = new URL(req.url, "http://127.0.0.1:9292").pathname;
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; connect-src 'self' http://127.0.0.1:4173; style-src 'self' 'unsafe-inline' https://proteinpantry.in https://cdn.shopify.com; script-src 'self'; img-src 'self' data: https://proteinpantry.in https://cdn.shopify.com; font-src 'self' data: https://cdn.shopify.com https://proteinpantry.in; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
      );
      if (u.startsWith("/assets/") && assets.includes(u.slice(8))) {
        const type = {
          css: "text/css",
          js: "text/javascript",
          png: "image/png",
          gif: "image/gif",
          woff: "font/woff",
        }[u.split(".").pop()];
        res.setHeader("Content-Type", type);
        const data = fs.readFileSync(theme + u);
        return res.end(
          type === "text/css"
            ? data.toString().replace(/@font-face\s*\{[^}]+\}/g, "")
            : data,
        );
      }
      if (u === "/local-ui.js" || u === "/demo.js") {
        res.setHeader("Content-Type", "text/javascript");
        return res.end(fs.readFileSync(__dirname + u));
      }
      if (u.endsWith(".js")) {
        res.setHeader("Content-Type", "application/json");
        if (req.method === "POST") {
          if (
            !["http://127.0.0.1:9292", "http://localhost:9292"].includes(
              req.headers.origin,
            )
          )
            return res.writeHead(403).end();
          if (u === "/cart/clear.js") cart.clear();
          else if (u === "/cart/add.js") {
            let raw = "";
            for await (const c of req) {
              raw += c;
              if (raw.length > 8000) return res.writeHead(413).end();
            }
            for (const { id, quantity } of JSON.parse(raw).items) {
              if (
                !products.some((p) => p.variants.some((v) => v.id === id)) ||
                !Number.isInteger(quantity) ||
                quantity < 1 ||
                quantity > 99
              )
                return res.writeHead(422).end("{}");
              cart.set(id, (cart.get(id) || 0) + quantity);
            }
          }
        }
        return res.end(JSON.stringify({ items: items() }));
      }
      if (u === "/favicon.ico") return res.writeHead(204).end();
      if (!allowed.test(u) && u !== "/demo") return res.writeHead(404).end();
      let page;
      try {
        const home = await snapshot("/");
        for (const p of products) {
          const key = p.handle === "ghee-roast-chaap" ? "ghee-roast" : p.handle;
          const info = home.catalog[key];
          if (info) {
            p.featured_image = info.image;
            p.url = "/products/" + key;
            if (info.price > 0) {
              p.variants[0].price = info.price;
              p.variants[1].price = 2 * info.price;
            }
          }
        }
        if (u !== "/demo") page = await snapshot(u);
      } catch {
        console.warn("Store snapshot unavailable; showing local test tools");
      }
      const product = products.find((p) => p.url === u);
      const widget = await engine.renderFile("chatbot-widget", {
        theme: { role: "development" },
        preview_api: "http://127.0.0.1:4173/api",
        collections: { all: { products } },
        product,
      });
      if (page) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.end(
          page.html.replace(
            "</body>",
            () =>
              widget +
              '<script src="/local-ui.js"></script><script src="/assets/chatbot-widget.js"></script></body>',
          ),
        );
      }
      const cards = products
        .map(
          (p) =>
            '<a href="' +
            p.url +
            '"><strong>' +
            p.title +
            "</strong><br>" +
            foods[p.handle].protein +
            " g protein · ₹" +
            p.variants[0].price / 100 +
            "</a>",
        )
        .join("");
      const html = fs
        .readFileSync(__dirname + "/demo.html", "utf8")
        .replace("WIDGET", widget)
        .replace("CARDS", cards)
        .replace("TITLE", product?.title || "Protein GPT")
        .replace(
          "INFO",
          product
            ? foods[product.handle].ingredients
            : "Try the storefront widget with a simulated cart and test orders.",
        );
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(html);
    } catch (e) {
      console.error("Local preview request failed");
      res.writeHead(500).end("Local preview error");
    }
  })
  .listen(9292, "127.0.0.1", () => console.log("http://127.0.0.1:9292"));
