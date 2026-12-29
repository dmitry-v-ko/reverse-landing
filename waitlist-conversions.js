const { timingSafeEqual } = require('node:crypto');
const { PostHog } = require('posthog-node');
const { findWaitlistContact, normalizeEmail } = require('./waitlist');

const stages = new Set(['app_registered', 'app_first_open']);
const userIdPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const eventIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function isAuthorized(authorization, token) {
  const supplied = Buffer.from(authorization ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function parseConversion(body) {
  const email = normalizeEmail(body?.verified_email);
  const userId = body?.user_id;
  const eventId = body?.event_id;
  const timestamp = new Date(typeof body?.occurred_at === 'string' ? body.occurred_at : NaN);
  if (!email || typeof userId !== 'string' || !userIdPattern.test(userId) || !stages.has(body.event) ||
      typeof eventId !== 'string' || !eventIdPattern.test(eventId) || Number.isNaN(timestamp.getTime())) {
    return null;
  }
  return { email, userId, eventId, timestamp, event: body.event };
}

async function sendConversion(conversion, contact, key, fetcher) {
  const properties = { client_id: 'reverse', waitlist_id: contact.id };
  if (typeof contact.adId === 'string' && /^\d{16,20}$/.test(contact.adId)) properties.ad_id = contact.adId;
  if (typeof contact.pairId === 'string' && /^p[a-p]{16}$/.test(contact.pairId)) properties.pair_id = contact.pairId;

  let delivered = false;
  const client = new PostHog(key, {
    host: 'https://eu.i.posthog.com',
    disableGeoip: true,
    fetchRetryCount: 0,
    requestTimeout: 5000,
    fetch: async (url, options) => {
      const response = await fetcher(url, options);
      if (url === 'https://eu.i.posthog.com/batch/' && response.ok) delivered = true;
      return response;
    },
  });
  try {
    await client.captureImmediate({
      distinctId: conversion.userId,
      event: conversion.event,
      timestamp: conversion.timestamp,
      uuid: conversion.eventId,
      properties,
    });
  } finally {
    await client.shutdown();
  }
  if (!delivered) throw new Error('PostHog capture failed');
}

function waitlistConversion({ env = process.env, fetcher = fetch } = {}) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = env.REVERSE_APP_EVENTS_TOKEN;
    const loopsKey = env.LOOPS_API_KEY_REVERSE;
    const projectKey = env.POSTHOG_PROJECT_KEY;
    if (!token || !loopsKey || !projectKey) return res.status(503).json({ error: 'receiver_not_configured' });
    if (!isAuthorized(req.get('Authorization'), token)) return res.status(401).json({ error: 'unauthorized' });
    if (req.body?.analytics_consent !== true) return res.status(204).end();
    const conversion = parseConversion(req.body);
    if (!conversion) return res.status(400).json({ error: 'invalid_conversion' });
    try {
      const contact = await findWaitlistContact(conversion.email, loopsKey, fetcher);
      if (!contact) return res.status(204).end();
      await sendConversion(conversion, contact, projectKey, fetcher);
      return res.status(202).json({ waitlist_id: contact.id });
    } catch {
      return res.status(502).json({ error: 'delivery_failed' });
    }
  };
}

module.exports = { waitlistConversion };
