const $ = (s) => document.querySelector(s);
function openBot(tab = "chat") {
  if ($(".pp-chatbot__panel").hidden) $(".pp-chatbot__launcher").click();
  $('.pp-chatbot [data-tab="' + tab + '"]')?.click();
}
async function refresh() {
  const { items } = await (await fetch("/cart.js")).json();
  $("#bag").textContent =
    items
      .map(
        (i) =>
          i.quantity + " × " + i.title + " · ₹" + (i.quantity * i.price) / 100,
      )
      .join(" / ") || "Your cart is empty.";
}
async function emptyCart() {
  await fetch("/cart/clear.js", { method: "POST" });
  refresh();
}
window.Shopflo = { refreshCart: refresh };
window._globalViewCart = () =>
  $("#cart").scrollIntoView({ behavior: "smooth" });
refresh();
for (const q of [
  "Help me choose a snack",
  "Do you deliver to Jaipur?",
  "I have a soy allergy",
  "How do I cook cutlets?",
]) {
  const b = document.createElement("button");
  b.textContent = q;
  b.onclick = () => {
    openBot();
    $(".pp-chatbot__new-chat").click();
    $("[name=message]").value = q;
    $(".pp-chatbot__chat-form").requestSubmit();
  };
  $("#ask").append(b);
}
document.addEventListener(
  "click",
  (e) => {
    const a = e.target.closest(".pp-chatbot a");
    if (a && !a.getAttribute("href")?.startsWith("/products/")) {
      e.preventDefault();
      alert("Support and store policy links are disabled in this local demo.");
    }
  },
  true,
);

document.querySelector(".primary").onclick = () => openBot();
document.querySelector(".primary + button").onclick = () => openBot("track");
document.querySelector("#bag + button").onclick = emptyCart;
