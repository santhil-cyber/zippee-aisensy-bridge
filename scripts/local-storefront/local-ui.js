(() => {
  const showCart = () => location.assign("/demo#cart");
  window._globalViewCart = showCart;
  const refreshCart = async () => {
    const { items } = await (await fetch("/cart.js")).json();
    document.querySelector("#local-count").textContent =
      "Cart (" + items.reduce((n, i) => n + i.quantity, 0) + ")";
  };
  window.Shopflo = { refreshCart };
  refreshCart();
  document
    .querySelectorAll("#cart-toggle")
    .forEach((el) => (el.onclick = showCart));
  document
    .querySelectorAll(".shop-all-button,.mobile-nav-toggle")
    .forEach((el) => (el.onclick = () => location.assign("/collections/all")));
  document.addEventListener("submit", (event) => {
    if (!event.target.closest(".pp-chatbot")) event.preventDefault();
  });
  document.addEventListener(
    "click",
    async (event) => {
      const a = event.target.closest("a");
      if (a && new URL(a.href, location.href).origin !== location.origin) {
        event.preventDefault();
        return;
      }
      const btn = event.target.closest(".shop-add-cart-btn");
      if (!btn) return;
      event.preventDefault();
      const card = btn.closest("a.product-card");
      const item = Array.from(
        document.querySelector(".pp-chatbot template").content.children,
      ).find((el) => el.dataset.url === card?.getAttribute("href"));
      if (!item) {
        location.assign("/demo");
        return;
      }
      const r = await fetch("/cart/add.js", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            { id: Number(item.firstElementChild.dataset.id), quantity: 1 },
          ],
        }),
      });
      if (r.ok) {
        btn.textContent = "Added locally";
        refreshCart();
      }
    },
    true,
  );
})();
