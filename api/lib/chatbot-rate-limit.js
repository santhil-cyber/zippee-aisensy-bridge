'use strict';
const { Redis } = require('@upstash/redis');
const { createHash } = require('node:crypto');
let redis;

async function limit(req, name, maximum) {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || process.env.REDIS_REST_API_URL;
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || process.env.REDIS_REST_API_TOKEN;
  if (!url || !token) throw new Error('Chat rate limiting unavailable');
  redis ||= new Redis({ url, token });
  const ip = String(
    req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress,
  )
    .split(',')[0]
    .trim();
  const minute = Math.floor(Date.now() / 60000);
  const key = ['pp', name, minute, createHash('sha256').update(ip).digest('hex')].join(':');
  const [count] = await redis.multi().incr(key).expire(key, 120).exec();
  return { success: count <= maximum, reset: (minute + 1) * 60000 };
}

exports.checkChatRateLimit = (req) => limit(req, 'chat', 30);
exports.checkOrderRateLimit = (req) => limit(req, 'tracking', 10);
