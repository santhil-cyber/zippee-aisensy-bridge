/**
 * Shopify Admin API Helper
 * ------------------------
 * Checks if a customer with a given phone number or email has placed an order in Shopify.
 */

const axios = require('axios');

const SHOPIFY_STORE_DOMAIN = process.env.SHOPIFY_STORE_DOMAIN || '0nb9nh-8p.myshopify.com';
const SHOPIFY_ADMIN_TOKEN = process.env.SHOPIFY_ADMIN_TOKEN;

/**
 * Check if a customer has placed an order since the given date
 * @param {string} phone - Customer phone (+91...)
 * @param {string} email - Customer email
 * @param {string} sinceDate - ISO Date string
 * @returns {Promise<boolean>} - true if order exists, false otherwise
 */
async function hasPlacedOrder(phone, email, sinceDate) {
  if (!SHOPIFY_ADMIN_TOKEN) {
    console.warn('[Shopify API] No SHOPIFY_ADMIN_TOKEN configured. Skipping live Shopify check.');
    return false;
  }

  try {
    // 1. Search customer by phone (or email)
    const cleanPhone = phone ? phone.replace(/\D/g, '') : '';
    const phoneQuery = cleanPhone.slice(-10); // last 10 digits

    let query = '';
    if (phoneQuery) {
      query = `phone:*${phoneQuery}*`;
    } else if (email) {
      query = `email:${email}`;
    }

    if (!query) return false;

    const url = `https://${SHOPIFY_STORE_DOMAIN}/admin/api/2024-10/orders.json?status=any&query=${encodeURIComponent(query)}&limit=10`;

    const response = await axios.get(url, {
      headers: {
        'X-Shopify-Access-Token': SHOPIFY_ADMIN_TOKEN,
        'Content-Type': 'application/json',
      },
      timeout: 5000,
    });

    const allOrders = response.data?.orders || [];

    if (allOrders.length === 0) {
      return false;
    }

    // 2. CRITICAL: Filter out false positives from wildcard search
    // Shopify's phone:*XXXXXXXXXX* can match other customers whose phones
    // contain similar digit sequences. We must verify the phone actually matches.
    const orders = allOrders.filter(order => {
      const orderPhones = [
        order.shipping_address?.phone,
        order.billing_address?.phone,
        order.customer?.phone,
        order.customer?.default_address?.phone,
        order.phone,
      ].filter(Boolean).map(p => p.replace(/\D/g, ''));

      // Check if any phone on this order contains our 10-digit query
      return orderPhones.some(p => p.includes(phoneQuery));
    });

    if (orders.length === 0) {
      // Wildcard matched but none of the orders belong to this phone
      console.log(`[Shopify API] Wildcard returned ${allOrders.length} orders but none match ${phone} — false positive filtered out.`);
      return false;
    }

    // If sinceDate is provided, check if any order was placed after that date
    if (sinceDate) {
      const targetTime = new Date(sinceDate).getTime();
      const hasRecentOrder = orders.some(o => new Date(o.created_at).getTime() >= targetTime);
      return hasRecentOrder;
    }

    // Any verified order counts as conversion
    return orders.length > 0;

  } catch (error) {
    console.error(`[Shopify API Check Error for ${phone}]:`, error.response?.data || error.message);
    return false;
  }
}

/**
 * Fetch customer name and phone for a given order identifier (e.g. #1042, 1042, PPY18583)
 * @param {string} orderIdentifier 
 * @returns {Promise<{orderId: string, customerName: string, customerPhone: string, city: string}|null>}
 */
async function findOrder(orderIdentifier, { checkoutOnly = false } = {}) {
  if (checkoutOnly && !SHOPIFY_ADMIN_TOKEN) throw new Error("Shopify unavailable");
  if (!SHOPIFY_ADMIN_TOKEN || !orderIdentifier) {
    return null;
  }

  try {
    const cleanId = String(orderIdentifier).trim();
    const cleanNoHash = cleanId.replace(/^#/, '');

    // 1. Try querying by order name
    let url = `https://${SHOPIFY_STORE_DOMAIN}/admin/api/2024-10/orders.json?status=any&name=${encodeURIComponent(cleanId)}&limit=1`;
    let response = await axios.get(url, {
      headers: {
        'X-Shopify-Access-Token': SHOPIFY_ADMIN_TOKEN,
        'Content-Type': 'application/json',
      },
      timeout: 6000,
    });

    let orders = response.data?.orders || [];

    // 2. If not found, try search query
    if (orders.length === 0 && cleanNoHash) {
      const searchUrl = `https://${SHOPIFY_STORE_DOMAIN}/admin/api/2024-10/orders.json?status=any&query=name:${encodeURIComponent(cleanNoHash)}&limit=1`;
      const searchRes = await axios.get(searchUrl, {
        headers: {
          'X-Shopify-Access-Token': SHOPIFY_ADMIN_TOKEN,
          'Content-Type': 'application/json',
        },
        timeout: 6000,
      });
      orders = searchRes.data?.orders || [];
    }

    // 3. If still not found and cleanId is numeric, try order ID directly
    if (orders.length === 0 && /^\d+$/.test(cleanId)) {
      try {
        const idUrl = `https://${SHOPIFY_STORE_DOMAIN}/admin/api/2024-10/orders/${cleanId}.json`;
        const idRes = await axios.get(idUrl, {
          headers: {
            'X-Shopify-Access-Token': SHOPIFY_ADMIN_TOKEN,
            'Content-Type': 'application/json',
          },
          timeout: 6000,
        });
        if (idRes.data?.order) {
          orders = [idRes.data.order];
        }
      } catch (_) {}
    }

    if (orders.length > 0) {
      if (checkoutOnly) {
        const order = orders[0];
        const { orderId, orderNumber, fulfillments, fulfillmentStatus, cancelledAt } = formatOrderResult(order);
        return {
          orderId, orderNumber, fulfillments, fulfillmentStatus, cancelledAt,
          email: order.email,
          customerPhones: [order.phone, order.shipping_address?.phone, order.billing_address?.phone].filter(Boolean),
        };
      }
      return formatOrderResult(orders[0]);
    }

    return null;
  } catch (error) {
    if (checkoutOnly) throw error;
    console.error(`[Shopify Find Order Error for ${orderIdentifier}]:`, error.response?.data || error.message);
    return null;
  }
}

/**
 * Find the latest order for a customer by phone number
 * @param {string} phone
 * @returns {Promise<object|null>}
 */
async function findOrderByPhone(phone) {
  if (!SHOPIFY_ADMIN_TOKEN || !phone) return null;
  try {
    const cleanPhone = String(phone).replace(/\D/g, '');
    const phoneQuery = cleanPhone.slice(-10);
    if (!phoneQuery) return null;

    const url = `https://${SHOPIFY_STORE_DOMAIN}/admin/api/2024-10/orders.json?status=any&query=${encodeURIComponent(`phone:*${phoneQuery}*`)}&limit=5`;
    const response = await axios.get(url, {
      headers: {
        'X-Shopify-Access-Token': SHOPIFY_ADMIN_TOKEN,
        'Content-Type': 'application/json',
      },
      timeout: 6000,
    });

    const allOrders = response.data?.orders || [];
    const matched = allOrders.find(order => {
      const orderPhones = [
        order.shipping_address?.phone,
        order.billing_address?.phone,
        order.customer?.phone,
        order.customer?.default_address?.phone,
        order.phone,
      ].filter(Boolean).map(p => p.replace(/\D/g, ''));
      return orderPhones.some(p => p.includes(phoneQuery));
    });

    if (matched) {
      return formatOrderResult(matched);
    }
    return null;
  } catch (error) {
    console.error(`[Shopify Find Order By Phone Error for ${phone}]:`, error.message);
    return null;
  }
}

/**
 * Format Shopify Order JSON into unified order details
 */
function formatOrderResult(order) {
  const customer = order.customer || {};
  const shipping = order.shipping_address || order.billing_address || {};
  const firstName = customer.first_name || shipping.first_name || 'Customer';
  const rawPhone = shipping.phone || customer.phone || customer.default_address?.phone || order.phone;
  const city = shipping.city || customer.default_address?.city || '';
  const province = shipping.province || customer.default_address?.province || '';

  const items = (order.line_items || []).map(item => ({
    title: item.title,
    quantity: item.quantity,
    price: item.price,
  }));

  const fulfillments = (order.fulfillments || []).map(f => ({
    status: f.status,
    shipmentStatus: f.shipment_status,
    trackingCompany: f.tracking_company,
    trackingNumber: f.tracking_number,
    trackingUrl: f.tracking_url,
    updatedAt: f.updated_at,
  }));

  return {
    orderId: order.name || `#${order.order_number}` || String(order.id),
    orderNumber: String(order.order_number || ''),
    customerName: firstName,
    customerPhone: rawPhone,
    city: city,
    province: province,
    createdAt: order.created_at,
    financialStatus: order.financial_status,
    fulfillmentStatus: order.fulfillment_status,
    cancelledAt: order.cancelled_at,
    cancelReason: order.cancel_reason,
    totalPrice: order.total_price,
    items: items,
    fulfillments: fulfillments,
  };
}

/**
 * Tag a Shopify order via Admin API
 * @param {string|number} orderId - Shopify numeric order ID
 * @param {string|Array} existingTags - Current tags on the order
 * @param {string} tagToAdd - Tag to add (e.g., "DAAKIT-2HR")
 * @returns {Promise<boolean>} - true if tagged or already has tag, false on error
 */
async function tagOrder(orderId, existingTags, tagToAdd) {
  if (!orderId || !tagToAdd) return false;
  if (!SHOPIFY_ADMIN_TOKEN) {
    console.warn('[Shopify API] No SHOPIFY_ADMIN_TOKEN configured. Cannot tag order.');
    return false;
  }

  try {
    let currentTags = [];
    if (Array.isArray(existingTags)) {
      currentTags = existingTags.map(t => String(t).trim());
    } else if (typeof existingTags === 'string' && existingTags.trim()) {
      currentTags = existingTags.split(',').map(t => t.trim());
    }

    if (currentTags.some(t => t.toLowerCase() === tagToAdd.toLowerCase())) {
      console.log(`[Shopify API] Order ${orderId} already has tag "${tagToAdd}". Skipping.`);
      return true;
    }

    currentTags.push(tagToAdd);
    const updatedTags = currentTags.filter(Boolean).join(', ');

    const url = `https://${SHOPIFY_STORE_DOMAIN}/admin/api/2024-10/orders/${orderId}.json`;
    await axios.put(
      url,
      { order: { id: orderId, tags: updatedTags } },
      {
        headers: {
          'X-Shopify-Access-Token': SHOPIFY_ADMIN_TOKEN,
          'Content-Type': 'application/json',
        },
        timeout: 6000,
      }
    );

    console.log(`[Shopify API] ✅ Order ${orderId} successfully tagged with "${tagToAdd}"`);
    return true;
  } catch (error) {
    console.error(`[Shopify API] ❌ Failed to tag order ${orderId} with "${tagToAdd}":`, error.response?.data || error.message);
    return false;
  }
}

module.exports = {
  hasPlacedOrder,
  findOrder,
  findOrderByPhone,
  tagOrder,
};

