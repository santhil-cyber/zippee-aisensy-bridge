'use strict';

const { findOrder } = require('./lib/shopify');
const { getEasyEcomOrder } = require('./lib/easyecom');
const { checkOrderRateLimit } = require('./lib/chatbot-rate-limit');
const {
  isValidEmail,
  isValidIndianPhone,
  matchesCheckoutContact,
  normalizePhone,
  setChatCors,
} = require('./lib/chatbot-guards');

const NOT_FOUND_REPLY =
  'We could not verify that order. Check the order number and the phone or email used at checkout, then try again.';
const SAFE_ERROR_REPLY =
  'We could not check the delivery status right now. Please try again shortly or contact support.';

function parseBody(body) {
  if (typeof body !== 'string') return body || {};
  try {
    return JSON.parse(body);
  } catch (_) {
    return {};
  }
}

function isSecureTrackingUrl(value) {
  try {
    return new URL(value).protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function buildOrderStatus(order, easyEcomOrder) {
  const fulfillment = (order.fulfillments || []).at(-1) || null;
  const shipmentStatus = String(fulfillment?.shipmentStatus || '')
    .toLowerCase()
    .replace(/[ -]/g, '_');
  const fulfillmentStatus = String(fulfillment?.status || order.fulfillmentStatus || '').toLowerCase();
  const warehouseStatus = String(easyEcomOrder?.status || '').toLowerCase();

  if (order.cancelledAt) {
    return { status: 'CANCELLED', statusText: 'This order was cancelled.', step: 0 };
  }

  if (shipmentStatus === 'delivered' || fulfillmentStatus === 'delivered' || warehouseStatus === 'delivered') {
    return { status: 'DELIVERED', statusText: 'Your order has been marked delivered.', step: 4 };
  }

  if (
    shipmentStatus === 'out_for_delivery' ||
    shipmentStatus === 'ofd' ||
    warehouseStatus.includes('out for delivery')
  ) {
    return { status: 'OUT_FOR_DELIVERY', statusText: 'Your order is out for delivery.', step: 3 };
  }

  if (shipmentStatus === 'in_transit' || warehouseStatus.includes('transit')) {
    return { status: 'IN_TRANSIT', statusText: 'Your order is with the delivery partner.', step: 2 };
  }

  if (warehouseStatus.includes('manifest') || warehouseStatus.includes('dispatch')) {
    return {
      status: 'READY_FOR_DISPATCH',
      statusText: 'Your order is packed and awaiting courier pickup.',
      step: 2,
    };
  }

  if (warehouseStatus.includes('pack')) {
    return { status: 'PREPARING', statusText: 'Your order is being packed.', step: 1 };
  }

  if (fulfillmentStatus === 'fulfilled') {
    return { status: 'IN_TRANSIT', statusText: 'Your order has been handed to the delivery partner.', step: 2 };
  }

  return { status: 'CONFIRMED', statusText: 'Your order is confirmed and being prepared.', step: 1 };
}

module.exports = async (req, res) => {
  if (!setChatCors(req, res)) {
    return res.status(403).json({ found: false, error: 'Origin not allowed.' });
  }

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method === 'GET') {
    return res.status(200).json({ status: 'active', service: 'Verified order status lookup' });
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ found: false, error: 'Method not allowed.' });
  }

  let rateLimit;
  try {
    rateLimit = await checkOrderRateLimit(req);
  } catch (error) {
    console.error('[Order lookup] Rate limiting is unavailable:', error.message);
    return res.status(503).json({ found: false, error: SAFE_ERROR_REPLY });
  }

  if (!rateLimit.success) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((rateLimit.reset - Date.now()) / 1000))));
    return res.status(429).json({ found: false, error: 'Too many attempts. Please wait before trying again.' });
  }

  const body = parseBody(req.body);
  const orderNumber = typeof body.orderNumber === 'string' ? body.orderNumber.trim() : '';
  const contact = typeof body.contact === 'string' ? body.contact.trim() : '';
  const phone = normalizePhone(contact);
  const validContact = isValidEmail(contact) || (isValidIndianPhone(contact) && phone.length === 10);

  const validOrderNumber = /^#?(?:PPY\d{3,10}|\d{1,10})$/i.test(orderNumber);
  if (!validOrderNumber || !validContact || contact.length > 254) {
    return res
      .status(400)
      .json({ found: false, error: 'Enter a valid order number and checkout phone number or email.' });
  }

  try {
    const number = orderNumber.replace(/^#?(PPY)?/i, '');
    const order = await findOrder('PPY' + number, { checkoutOnly: true });
    if (
      !order ||
      String(order.orderId).replace(/^#?(PPY)?/i, '') !== number ||
      !matchesCheckoutContact(contact, order)
    ) {
      return res.status(404).json({ found: false, error: NOT_FOUND_REPLY });
    }

    let easyEcomOrder = null;
    try {
      easyEcomOrder = await getEasyEcomOrder(order.orderId);
    } catch (_) {
      // Shopify can still provide the latest available order status.
    }

    const status = buildOrderStatus(order, easyEcomOrder);
    const fulfillment = (order.fulfillments || []).at(-1) || null;
    const trackingUrl = fulfillment?.trackingUrl || easyEcomOrder?.trackingUrl || null;
    const trackingNumber = fulfillment?.trackingNumber || easyEcomOrder?.awbNumber || null;
    const trackingLink =
      trackingUrl && isSecureTrackingUrl(trackingUrl)
        ? trackingUrl
        : trackingNumber &&
            String(fulfillment?.trackingCompany || easyEcomOrder?.courierName || '')
              .toLowerCase()
              .includes('pikndel')
          ? `https://pikndel.com/tracking/${encodeURIComponent(trackingNumber)}`
          : null;

    return res.status(200).json({
      found: true,
      orderNumber: order.orderId,
      status: status.status,
      statusText: status.statusText,
      step: status.step,
      carrier: fulfillment?.trackingCompany || easyEcomOrder?.courierName || null,
      trackingUrl: trackingLink,
      eta: null,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error('[Order lookup] Commerce lookup failed.');
    return res.status(503).json({ found: false, error: SAFE_ERROR_REPLY });
  }
};
