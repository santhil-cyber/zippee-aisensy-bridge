'use strict';

const http = require('node:http');
const origins = ['http://127.0.0.1:9292', 'http://localhost:9292'];
process.env.CHAT_ALLOWED_ORIGINS = origins.join(',');
const handlers = new Map([
  ['/api/chat', require('../api/chat')],
  ['/api/chatbot-order-lookup', require('../api/chatbot-order-lookup')],
]);

http.createServer(async (req, res) => {
  const handler = handlers.get(req.url);
  if (!handler) return res.writeHead(404).end();
  if (req.headers.host !== '127.0.0.1:4173' ||
      (req.headers.origin && !origins.includes(req.headers.origin))) {
    return res.writeHead(403).end();
  }
  delete req.headers['x-forwarded-for'];
  delete req.headers['x-vercel-forwarded-for'];
  res.status = code => { res.statusCode = code; return res; };
  res.json = data => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(data));
  };
  try {
    req.body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      req.body += chunk;
      if (req.body.length > 65536) return res.writeHead(413).end();
    }
    await handler(req, res);
  } catch {
    if (!res.headersSent) res.statusCode = 500;
    res.end();
  }
}).listen(4173, '127.0.0.1', () => console.log('Protein GPT preview at http://127.0.0.1:4173/api'));
