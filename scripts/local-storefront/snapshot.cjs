// Read public store HTML only. Never forward browser cookies or proxy actions.
const cheerio = require("cheerio");
const site = "https://proteinpantry.in";
const pages = new Map();
const allowed = /^\/(?:$|(?:products|collections|pages)\/[a-zA-Z0-9_-]+$)/;
function snapshot(route) {
  if (!allowed.test(route)) throw Error("Unknown preview route");
  if (!pages.has(route))
    pages.set(
      route,
      fetch(site + route, {
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      })
        .then(async (r) => {
          if (!r.ok) throw Error("Public storefront HTTP " + r.status);
          const $ = cheerio.load(await r.text());
          $(
            'script,iframe,object,embed,base,meta[http-equiv],noscript,link:not([rel="stylesheet"]),.pp-chatbot,shopify-accelerated-checkout,form input[type=hidden]',
          ).remove();
          $("*").each((_, e) => {
            for (const attr of Object.keys(e.attribs)) {
              if (
                /^on|^srcdoc$|^nonce$|^formaction$|^action$|^ping$|^target$/i.test(
                  attr,
                )
              )
                $(e).removeAttr(attr);
            }
          });
          $("link[rel=stylesheet]").attr("media", "all");
          $(
            "link[href],img[src],source[src],video[poster],img[srcset],source[srcset]",
          ).each((_, e) => {
            for (const name of ["src", "srcset", "href", "poster"]) {
              const value = $(e).attr(name);
              if (value)
                $(e).attr(
                  name,
                  value
                    .replace(/(^|,\s*)\/\//g, "$1https://")
                    .replace(/(^|,\s*)\/cdn\//g, "$1" + site + "/cdn/"),
                );
            }
          });
          $("style").each((_, e) =>
            $(e).text(
              $(e)
                .text()
                .replace(/url\((['"]?)\/\//g, "url($1https://"),
            ),
          );
          $("a[href]").each((_, el) => {
            const a = $(el);
            let href = "#";
            try {
              const u = new URL(a.attr("href"), site);
              if (u.origin === site && allowed.test(u.pathname))
                href = u.pathname + u.hash;
              if (u.pathname === "/cart") href = "/demo#cart";
            } catch {}
            a.attr("href", href);
          });
          const catalog = {};
          $(".most-loved-section a.product-card").each((_, el) => {
            const a = $(el),
              key = a.attr("href")?.split("/").pop();
            if (key)
              catalog[key] = {
                image: a.find("img").first().attr("src"),
                price: Math.round(
                  parseFloat(a.find(".final-price").text()) * 100,
                ),
              };
          });
          $("head").append(
            '<link rel="stylesheet" href="/assets/chatbot-widget.css"><style>@font-face{font-family:Montserrat;src:url(/assets/Montserrat.woff)}.scroll-trigger,.scroll-trigger.animate--slide-in{opacity:1!important;transform:none!important}.pp-chatbot{font-size:14px;line-height:normal;letter-spacing:normal}.pp-chatbot__launcher{line-height:0}.pp-chatbot__launcher picture{display:block}.pp-chatbot__panel{letter-spacing:normal}#pp-local{position:fixed;left:12px;bottom:max(12px,env(safe-area-inset-bottom));z-index:99980;display:flex;gap:12px;font:600 11px/1.5 Arial,sans-serif;color:white;background:#211c19e8;padding:8px 13px;border-radius:20px;box-shadow:0 2px 10px #0002}#pp-local a{color:white;text-decoration:none}body.pp-chatbot-mobile-open #pp-local{display:none}</style>',
          );
          $("body").append(
            '<div id="pp-local"><a href="/demo">Local preview · Test tools</a><a href="/demo#cart" id="local-count">Cart</a></div>',
          );
          return { html: $.html(), catalog };
        })
        .catch((e) => {
          pages.delete(route);
          throw e;
        }),
    );
  return pages.get(route);
}
module.exports = { snapshot, allowed };
