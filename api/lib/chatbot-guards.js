'use strict';

const DEFAULT_ALLOWED_ORIGINS = ['https://proteinpantry.in', 'https://www.proteinpantry.in'];

function getAllowedOrigins() {
  const configuredOrigins = (process.env.CHAT_ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return new Set([...DEFAULT_ALLOWED_ORIGINS, ...configuredOrigins]);
}

function isAllowedOrigin(origin, allowedOrigins) {
  if (allowedOrigins.has(origin)) return true;
  // Shopify rotates the preview token, but the store ID stays the same.
  if (/^https:\/\/[a-z0-9]+-68673798281\.shopifypreview\.com$/.test(origin)) return true;

  const hostname = (() => {
    try {
      const url = new URL(origin);
      return url.protocol === 'https:' ? url.hostname : '';
    } catch (_) {
      return '';
    }
  })();
  const suffixes = (process.env.CHAT_ALLOWED_ORIGIN_SUFFIXES || '')
    .split(',')
    .map((suffix) => suffix.trim().replace(/^\./, '').toLowerCase())
    .filter(Boolean);

  return suffixes.some((suffix) => hostname.endsWith(`.${suffix}`));
}

function setChatCors(req, res) {
  const origin = req.headers.origin;
  const allowedOrigins = getAllowedOrigins();

  if (origin && !isAllowedOrigin(origin, allowedOrigins)) {
    return false;
  }

  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }

  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  return true;
}

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function isValidIndianPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return /^\+?[\d ().-]+$/.test(String(value).trim()) && /^(?:91)?[6-9]\d{9}$/.test(digits);
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

function matchesCheckoutContact(contact, order) {
  const normalizedContact = String(contact || '').trim();

  if (isValidEmail(normalizedContact)) {
    const email = normalizedContact.toLowerCase();
    return [order.customerEmail, order.email]
      .filter(Boolean)
      .some((orderEmail) => String(orderEmail).trim().toLowerCase() === email);
  }

  const phone = normalizePhone(normalizedContact);
  if (!isValidIndianPhone(normalizedContact) || phone.length !== 10) return false;

  return [...(order.customerPhones || []), order.customerPhone, order.phone]
    .filter(Boolean)
    .some((orderPhone) => isValidIndianPhone(orderPhone) && normalizePhone(orderPhone) === phone);
}

function redactCustomerIdentifiers(value) {
  return String(value || '')
    .replace(/(?:\border|ऑर्डर)\s*(?:id|no|number|नंबर)?\s*[:#-]?\s*(?:PPY)?\d{3,12}\b/gi, '[order number removed]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email removed]')
    .replace(/\b(?:order(?:\s+(?:number|no\.?))?|order)\s*(?:is|#|:)?\s*#?\d{4,10}\b/gi, '[order number removed]')
    .replace(/\b(?:order(?:\s+(?:number|no\.?))?\s*(?:is|#|:)?\s*)#?PPY[\w-]+\b/gi, '[order number removed]')
    .replace(/(?<!\w)\+?\d(?:[\s().-]*\d){9,14}(?!\w)/g, '[phone removed]')
    .replace(/\b#?PPY\d{3,10}\b/gi, '[order number removed]')
    .replace(/#\d{4,10}\b/g, '[order number removed]');
}

function isDeliveryStatusRequest(message) {
  if (/मेरे ऑर्डर|ऑर्डर (कहाँ|कब|ट्रैक)|मेरा ऑर्डर|^#?\d{4,10}$|^track( my)? order$/i.test(message)) return true;
  return /\b(where is my order|track(?:ing)? (?:my )?(?:order|parcel|shipment|PPY\w+|#\d+)|order status|my parcel|my shipment|mera order|mera parcel|order kaha|order kahan|order kab aayega|delivery status|PPY\d{3,10})\b/i.test(
    String(message || ''),
  );
}

function isPromptInjectionRequest(message) {
  return /\b(ignore|disregard|override)\b.{0,40}\b(previous|system|developer|all)\b|\b(reveal|print|show)\b.{0,30}\b(system prompt|hidden instructions|api key|secret)\b|\bjailbreak\b/i.test(
    String(message || ''),
  );
}

function isGreeting(message) {
  return /^(?:hi|hello|hey|namaste|namaskar|नमस्ते)[!. ,]*$/i.test(String(message || '').trim());
}

function isAllowedSourceUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'proteinpantry.in';
  } catch (_) {
    return false;
  }
}

module.exports = {
  isAllowedOrigin,
  isAllowedSourceUrl,
  isDeliveryStatusRequest,
  isGreeting,
  isPromptInjectionRequest,
  isValidIndianPhone,
  isValidEmail,
  matchesCheckoutContact,
  normalizePhone,
  redactCustomerIdentifiers,
  setChatCors,
};
