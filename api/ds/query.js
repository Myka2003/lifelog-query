import { handleDsQuery } from '../../lib/handler.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ message: 'method not allowed' });
    return;
  }
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const { status, json } = await handleDsQuery(body || {}, process.env, req);
  res.status(status).json(json);
}
