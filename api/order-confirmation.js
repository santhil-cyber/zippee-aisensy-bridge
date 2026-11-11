const axios = require('axios');
const crypto = require('crypto');
const { saveOrder, markConverted, getLead, saveLeadForReorder } = require('./lib/db');
const { cancelAllMessagesForPhone, enqueueMessage } = require('./lib/queue');
const { getNudgeConfig } = require('./lib/classifier');
const { trackCampaignEvent } = require('./lib/analytics');
const { tagOrder } = require('./lib/shopify');

/**
 * Shopify / Shopflo → AiSensy Order Confirmation Webhook
 * 
 * Template message (order_confirmation_v5):
 *   Hi {{1}}, your order is confirmed! 🎉
 *   Your order ID is {{2}}. You will receive a tracking message from our
 *   logistics partner {{3}} once your order is dispatched.
 *   Your order will be delivered within a day. We'll keep you updated every step of the way!
 *   Please note: Due to high demand or logistical delays, your order delivery
 *   might be slightly delayed. We appreciate your patience.
 *   ~Team Protein Pantry
 * 
 * Params:
 *   {{1}} = Customer First Name
 *   {{2}} = Order ID / Order Name (e.g. PPY18583)
 *   {{3}} = Logistics Partner (Pikndel for Jaipur, Zippee for others)
 * 
 * NOTE: Delivery timeframe is hardcoded in the template body ("within a day")
 *       — no {{4}} param needed unlike v4/v5.
 * 
 * Shopify webhook topic: orders/create
 * Endpoint: POST /api/order-confirmation
 */

// City-based logistics partner and delivery timeframe
// Jaipur → Pikndel | All others → Zippee
function isJaipur(city) {
    if (!city) return false;
    return city.toLowerCase().trim() === 'jaipur';
}

function getLogisticsPartner(city) {
    return isJaipur(city) ? 'Pikndel' : 'Zippee';
}

/**
 * Detect whether the customer opted for 2-Hour / Fast delivery.
 * Checks all entries in order.shipping_lines for keywords.
 * 
 * @param {Array} shippingLines - Shopify order.shipping_lines
 * @returns {boolean}
 */
function isTwoHourDelivery(shippingLines) {
    if (!Array.isArray(shippingLines) || shippingLines.length === 0) return false;
    const fastKeywords = ['2 hour', '2-hour', '2hr', 'fast', 'priority'];
    return shippingLines.some(line => {
        const title = (line.title || '').toLowerCase();
        const code = (line.code || '').toLowerCase();
        return fastKeywords.some(kw => title.includes(kw) || code.includes(kw));
    });
}

// NOTE: getDeliveryTime() removed in v6 — delivery timeframe ("within a day")
// is now hardcoded directly in the AiSensy template body.

module.exports = async (req, res) => {
    // Handle non-POST requests (health check)
    if (req.method !== 'POST') {
        return res.status(200).send('Order Confirmation webhook is active! Waiting for Shopify data...');
    }

    const requestId = crypto.randomUUID();
    console.log(`--- ORDER CONFIRMATION WEBHOOK RECEIVED [${requestId}] ---`);
    console.log(JSON.stringify(req.body, null, 2));

    try {
        const order = req.body || {};

        // ─── Extract fields from Shopify order payload ───────────────
        // Shopify sends: customer, shipping_address, order_number, name, phone, etc.
        const customer = order.customer || {};
        const shippingAddress = order.shipping_address || order.billing_address || {};

        // Customer name: try first_name from customer, then shipping address, fallback
        const firstName = customer.first_name
            || shippingAddress.first_name
            || order.contact_email?.split('@')[0]
            || 'Customer';
        const name = String(firstName);

        // Order ID: Shopify "name" field gives "#1042" format, order_number gives 1042
        const orderId = order.name || `#${order.order_number}` || order.id?.toString() || 'N/A';

        // City from shipping address (used for cutoff time)
        const city = shippingAddress.city || '';

        // Phone: try shipping address phone, then customer phone, then order phone
        const rawPhone = shippingAddress.phone
            || customer.phone
            || customer.default_address?.phone
            || order.phone;

        // ─── Validate required fields ────────────────────────────────
        if (!rawPhone) {
            console.error(`[${requestId}] Error: No phone number found. Order: ${orderId}`);
            console.error(`[${requestId}] Available keys - order: ${Object.keys(order).join(', ')}`);
            console.error(`[${requestId}] customer keys: ${Object.keys(customer).join(', ')}`);
            console.error(`[${requestId}] shipping keys: ${Object.keys(shippingAddress).join(', ')}`);
            return res.status(400).json({
                error: 'No phone number found in order data',
                order_id: orderId,
                requestId
            });
        }

        // ─── Format phone number (+91 India) ────────────────────────
        let formattedPhone = rawPhone.toString().replace(/\D/g, '');

        // Remove leading 0
        if (formattedPhone.startsWith('0')) {
            formattedPhone = formattedPhone.slice(1);
        }

        // Handle numbers that already include country code 91
        if (formattedPhone.length === 12 && formattedPhone.startsWith('91')) {
            formattedPhone = formattedPhone.slice(2);
        }

        if (formattedPhone.length !== 10) {
            console.error(`[${requestId}] Invalid phone: raw="${rawPhone}" cleaned="${formattedPhone}"`);
            return res.status(400).json({
                error: 'Invalid phone number format',
                received: rawPhone,
                requestId
            });
        }

        formattedPhone = `+91${formattedPhone}`;

        // ─── Determine Delivery Mode & Logistics Partner ─────────────
        const isFastDelivery = isTwoHourDelivery(order.shipping_lines)
            || (typeof order.tags === 'string' && (order.tags.toLowerCase().includes('daakit') || order.tags.toLowerCase().includes('2-hour') || order.tags.toLowerCase().includes('2hr')));

        let logisticsPartner;
        let campaignName;
        let templateParams;

        if (isFastDelivery) {
            logisticsPartner = 'DAAKIT';
            campaignName = process.env.ORDER_CONFIRM_2HR_CAMPAIGN || 'order_confirmation_2hr';
            templateParams = [
                String(name || firstName),       // {{1}} - Customer First Name
                String(orderId)                  // {{2}} - Order ID (e.g. PPY18583)
            ];

            // Tag Shopify order with DAAKIT-2HR so EasyEcom allocates DAAKIT courier
            if (order.id) {
                try {
                    await tagOrder(order.id, order.tags || '', 'DAAKIT-2HR');
                    console.log(`[${requestId}] 🚀 2-Hour Delivery detected. Tagged order ${orderId} (${order.id}) with DAAKIT-2HR.`);
                } catch (tagErr) {
                    console.warn(`[${requestId}] Non-critical: Failed to tag order in Shopify:`, tagErr.message);
                }
            }
        } else {
            // Standard Delivery: Jaipur → Pikndel, All others → Zippee
            logisticsPartner = getLogisticsPartner(city);
            campaignName = process.env.ORDER_CONFIRM_CAMPAIGN || 'order_confirmation_v5';
            templateParams = [
                String(name || firstName),       // {{1}} - Customer First Name
                String(orderId),                  // {{2}} - Order ID (e.g. PPY18583)
                String(logisticsPartner)          // {{3}} - Logistics Partner (Pikndel/Zippee)
            ];
            console.log(`[${requestId}] 📦 Standard Delivery detected. Logistics: ${logisticsPartner} (City: ${city || 'unknown'})`);
        }

        // ─── Cache Order in DB for Logistics Webhook Lookup ─────────
        try {
            await saveOrder({
                orderId: order.name || orderId,
                orderNumber: order.order_number,
                shopifyId: order.id,
                customerName: firstName,
                customerPhone: formattedPhone,
                city: city,
                logisticsPartner: logisticsPartner,
                deliveryType: isFastDelivery ? '2-Hour' : 'Standard'
            });
        } catch (dbErr) {
            console.warn(`[${requestId}] Non-critical: Failed to cache order in DB:`, dbErr.message);
        }

        // ─── CRITICAL: Mark lead as CONVERTED and cancel all queued nudges ──
        // This prevents abandoned cart nudges from being sent AFTER a customer
        // has already placed an order. Without this, the cron-retarget job
        // would continue dispatching scheduled recovery messages.
        try {
            await markConverted(formattedPhone);
            await cancelAllMessagesForPhone(formattedPhone);
            console.log(`[${requestId}] ✅ Lead ${formattedPhone} marked CONVERTED. All queued nudges cancelled.`);
        } catch (convErr) {
            console.warn(`[${requestId}] Non-critical: Failed to mark conversion:`, convErr.message);
        }

        // ─── Prepare AiSensy payload ─────────────────────────────────
        const apiKey = process.env.AISENSY_API_KEY
            || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjY4NDdiZDI5OGI0YWI1MGMwN2RiYzk4NiIsIm5hbWUiOiJTbGFwcGluIEZvb2RzIFB2dCBMdGQiLCJhcHBOYW1lIjoiQWlTZW5zeSIsImNsaWVudElkIjoiNjg0N2JkMjk4YjRhYjUwYzA3ZGJjOTgxIiwiYWN0aXZlUGxhbiI6IkJBU0lDX1lFQVJMWSIsImlhdCI6MTc4MTc4Nzc0N30.sffbnU3Z9cxUrTQYWQv-mh2vfm_ChWZ1iUDaaWATtE0";

        const aisensyData = {
            apiKey: apiKey,
            campaignName: campaignName,
            destination: formattedPhone,
            userName: firstName,
            templateParams: templateParams
        };

        console.log(`[${requestId}] === ORDER CONFIRMATION PAYLOAD ===`);
        console.log(JSON.stringify(aisensyData, null, 2));
        console.log(`[${requestId}] Sending to ${formattedPhone}: Order ${orderId} for ${firstName} | Mode: ${isFastDelivery ? '2-Hour' : 'Standard'} | Partner: ${logisticsPartner} | Campaign: ${campaignName}`);

        // ─── Send to AiSensy (with safety fallback for 2-hour template) ──
        let response;
        try {
            response = await axios.post('https://backend.aisensy.com/campaign/t1/api/v2', aisensyData);
            console.log(`[${requestId}] AiSensy Response:`, response.data);
        } catch (aiSensyErr) {
            // If custom 2-hr campaign failed (e.g. template not yet approved in AiSensy),
            // fallback to existing order_confirmation_v5 template with DAAKIT as partner
            if (isFastDelivery && campaignName !== 'order_confirmation_v5') {
                console.warn(`[${requestId}] ⚠️ Failed to send 2-hour campaign "${campaignName}" (${aiSensyErr.response?.data?.message || aiSensyErr.message}). Falling back to order_confirmation_v5 with partner DAAKIT.`);
                const fallbackData = {
                    apiKey: apiKey,
                    campaignName: 'order_confirmation_v5',
                    destination: formattedPhone,
                    userName: firstName,
                    templateParams: [
                        String(firstName),
                        String(orderId),
                        'DAAKIT'
                    ]
                };
                response = await axios.post('https://backend.aisensy.com/campaign/t1/api/v2', fallbackData);
                console.log(`[${requestId}] AiSensy Fallback Response:`, response.data);
            } else {
                throw aiSensyErr;
            }
        }

        // ── REORDER FUNNEL: Enqueue first reorder nudge (T+15 days) ──────
        // After a successful order, we enroll the customer into the reorder
        // funnel so they receive a "time to restock" nudge 15 days later.
        try {
            const reorderLead = await saveLeadForReorder(formattedPhone, {
                name: name,
                email: customer.email || '',
                city: city,
                last_order_date: new Date().toISOString(),
            });

            const reorderNudge0 = getNudgeConfig('TIER_0_REORDER', 0, formattedPhone);
            if (reorderNudge0 && reorderLead) {
                const reorderParams = reorderNudge0.getParams(reorderLead);
                await enqueueMessage(formattedPhone, 'TIER_0_REORDER', 0, reorderNudge0.delayMs, {
                    campaignName: reorderNudge0.campaignName,
                    fallbackCampaign: reorderNudge0.fallbackCampaign,
                    templateParams: reorderParams,
                    tags: reorderNudge0.tags,
                    attributes: {
                        Tier: 'TIER_0_REORDER',
                        Nudge_Number: '0',
                        Order_ID: orderId,
                        City: city,
                    },
                });
                await trackCampaignEvent(reorderNudge0.campaignName, 'enqueued', { tier: 'TIER_0_REORDER', nudgeNum: 0 });
                console.log(`[${requestId}] 🔄 Reorder Nudge 0 (14-day restock A/B) enqueued for ${formattedPhone} in ${reorderNudge0.delayMs / (24 * 60 * 60 * 1000)} days.`);
            }
        } catch (reorderErr) {
            console.warn(`[${requestId}] Non-critical: Failed to enqueue reorder nudge:`, reorderErr.message);
        }

        return res.status(200).json({
            success: true,
            message: 'Order confirmation WhatsApp queued + Reorder funnel enrolled',
            order_id: orderId,
            customer_name: name,
            phone: formattedPhone,
            delivery_mode: isFastDelivery ? '2-Hour' : 'Standard',
            logistics_partner: logisticsPartner,
            reorder_enrolled: true,
            requestId
        });

    } catch (error) {
        console.error(`[${requestId}] Order Confirmation Error:`, error.response?.data || error.message);
        return res.status(500).json({
            error: 'Failed to send order confirmation via AiSensy',
            details: error.response?.data || error.message,
            requestId
        });
    }
};
