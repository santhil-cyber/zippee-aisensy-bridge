'use strict';

const { answerStoreQuestion } = require('./lib/chatbot-shopping');
const { checkChatRateLimit } = require('./lib/chatbot-rate-limit');
const {
  isDeliveryStatusRequest,
  isGreeting,
  isPromptInjectionRequest,
  redactCustomerIdentifiers,
  setChatCors,
} = require('./lib/chatbot-guards');

const DELIVERY_REPLY =
  'For your privacy, please use the secure Track order form and enter your order number with the phone number or email used at checkout.';
const SAFE_ERROR_REPLY =
  "I'm having trouble checking our store information right now. Please try again in a moment or contact our support team.";

function parseBody(body) {
  if (typeof body !== 'string') return body || {};
  try {
    return JSON.parse(body);
  } catch (_) {
    return {};
  }
}

function cleanHistory(history) {
  if (!Array.isArray(history)) return [];

  return history
    .slice(-12)
    .filter((entry) => entry && ['user', 'assistant'].includes(entry.role) && typeof entry.content === 'string')
    .map((entry) => ({
      role: entry.role,
      content: redactCustomerIdentifiers(entry.content.trim()).slice(0, 500),
    }))
    .filter((entry) => entry.content);
}

module.exports = async (req, res) => {
  if (!setChatCors(req, res)) {
    return res.status(403).json({ success: false, error: 'Origin not allowed.' });
  }

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method === 'GET') {
    return res.status(200).json({ status: 'active', service: 'Protein Pantry Support Chat' });
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed.' });
  }

  let rateLimit;
  try {
    rateLimit = await checkChatRateLimit(req);
  } catch (error) {
    console.error('[Chat] Rate limiting is unavailable:', error.message);
    return res.status(503).json({ success: false, error: SAFE_ERROR_REPLY });
  }

  if (!rateLimit.success) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((rateLimit.reset - Date.now()) / 1000))));
    return res.status(429).json({ success: false, error: 'Please wait a moment before sending another message.' });
  }

  const body = parseBody(req.body);
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message || message.length > 1200) {
    return res.status(400).json({ success: false, error: 'Send a message with up to 1,200 characters.' });
  }

  if (!/refund|damaged|complaint|cancel|खराब|रिफंड/i.test(message) && isDeliveryStatusRequest(message)) {
    return res.status(200).json({
      success: true,
      reply: /[\u0900-\u097F]/.test(message)
        ? 'ऑर्डर ट्रैक करने के लिए फॉर्म में अपना ऑर्डर नंबर और चेकआउट वाला फोन या ईमेल भरें।'
        : DELIVERY_REPLY,
      sources: [],
      action: 'track_order',
    });
  }

  if (isPromptInjectionRequest(message)) {
    return res.status(200).json({
      success: true,
      reply:
        'I can help with Protein Pantry products, ingredients, cooking, store policies, or verified order tracking.',
      sources: [],
    });
  }

  if (isGreeting(message)) {
    const isHindiGreeting = /^(?:namaste|namaskar|नमस्ते)/i.test(message);
    return res.status(200).json({
      success: true,
      reply: message.startsWith('नमस्ते')
        ? 'नमस्ते! आपको किस तरह का स्नैक पसंद है?'
        : isHindiGreeting
          ? 'Namaste! Aap products, ingredients, cooking, ya store policies ke baare mein pooch sakte hain. Order track karne ke liye Track an order form use karein.'
          : 'Hi! What are you in the mood for? I can help you choose a snack, check ingredients or track an order.',
      sources: [],
    });
  }

  try {
    const safeMessage = redactCustomerIdentifiers(message);
    const answer = await answerStoreQuestion(safeMessage, cleanHistory(body.history), body.context);
    return res.status(200).json({ success: true, ...answer });
  } catch (error) {
    console.error('[Chat] Request failed.');
    return res.status(503).json({ success: false, error: SAFE_ERROR_REPLY });
  }
};
