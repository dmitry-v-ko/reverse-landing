const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { gunzipSync } = require('node:zlib');

const adId = '120212345678901234';
const pairId = 'pabcdefghijklmnop';
const contactId = 'contact_123';
const email = 'person@example.test';
const fakeToken = 'test-app-events-token';

test('the main landing keeps Meta attribution in the tab and sends waitlist ID only after consent', () => {
  const code = fs.readFileSync(join(__dirname, '../public/assets/analytics-consent.js'), 'utf8');
  const session = new Map();
  const local = new Map();
  const storage = store => ({ getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) });
  function load(search, hostname = 'revrs.ai') {
    const events = [];
    const listeners = {};
    let settings, beforeSend, allowed = false;
    const window = {
      CookieConsent: { run: value => { settings = value; }, acceptedCategory: category => category === 'analytics' && allowed },
      addEventListener: (name, listener) => { listeners[name] = listener; },
      initializePostHog: callback => {
        beforeSend = callback;
        window.posthog = { __loaded: true, opt_in_capturing() {}, opt_out_capturing() {}, capture(event, properties) {
          const wire = beforeSend({ event, properties: { ...properties, $current_url: `https://revrs.ai/${search}` } });
          if (wire) events.push(wire);
        } };
      },
    };
    vm.runInNewContext(code, {
      window, document: { addEventListener() {} }, URLSearchParams,
      location: { search, hostname }, sessionStorage: storage(session), localStorage: storage(local),
    });
    return {
      events, window,
      consent: () => { allowed = true; settings.onConsent(); },
      saved: () => listeners['reverse:lead-saved']({ detail: { source: 'v4-hero', waitlistId: contactId } }),
    };
  }
  load(`?ad_id=${adId}&utm_source=meta&utm_content=${pairId}&utm_term=${email}`);
  const next = load('');
  next.saved();
  assert.deepEqual(next.events, []);
  assert.equal(next.window.reverseWaitlistAttribution().ad_id, adId);
  next.consent();
  next.saved();
  assert.deepEqual(next.events.map(event => event.event), ['$pageview', 'landing_view', 'lead_saved']);
  assert.equal(next.events[1].properties.ad_id, adId);
  assert.equal(next.events[2].properties.ad_id, adId);
  assert.equal(next.events[2].properties.pair_id, pairId);
  assert.equal(next.events[2].properties.waitlist_id, contactId);
  assert.ok(!JSON.stringify(next.events).includes(email));
  const preview = load(`?ad_id=${adId}`, 'preview.example.test');
  preview.consent();
  preview.saved();
  assert.deepEqual(preview.events.map(event => event.event), ['$pageview', 'lead_saved']);
  assert.equal(preview.events[1].properties.ad_id, undefined);
  assert.equal(preview.events[1].properties.waitlist_id, undefined);
  assert.equal(load('?ad_id=not-a-legal-id').window.reverseWaitlistAttribution().ad_id, undefined);
});

test('the same ad and waitlist ID reach Loops and both app events through the real API routes', async t => {
  const values = {
    DATABASE_URL: '',
    LOOPS_API_KEY_REVERSE: 'loops-test-key',
    POSTHOG_PROJECT_KEY: 'phc_test',
    REVERSE_APP_EVENTS_TOKEN: fakeToken,
  };
  for (const [key, value] of Object.entries(values)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const nativeFetch = globalThis.fetch;
  const updates = [], events = [];
  let contact, failPostHog = false;
  globalThis.fetch = async (url, options = {}) => {
    const destination = new URL(url);
    if (destination.hostname === 'app.loops.so' && destination.pathname === '/api/v1/contacts/update') {
      assert.equal(options.method, 'PUT');
      const update = JSON.parse(options.body);
      updates.push(update);
      contact = { ...contact, ...update, id: contactId };
      return Response.json({ success: true, id: contactId });
    }
    if (destination.hostname === 'app.loops.so' && destination.pathname === '/api/v1/contacts/find') {
      return Response.json(destination.searchParams.get('email') === contact?.email ? [contact] : []);
    }
    assert.equal(destination.href, 'https://eu.i.posthog.com/batch/');
    if (failPostHog) return Response.json({}, { status: 503 });
    const raw = Buffer.from(await new Response(options.body).arrayBuffer());
    const json = raw[0] === 0x1f ? gunzipSync(raw).toString() : raw.toString();
    events.push(...JSON.parse(json).batch);
    return Response.json({ status: 1 });
  };
  t.after(() => { globalThis.fetch = nativeFetch; });

  const app = require('../server');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const send = (path, body, token) => nativeFetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

  const lead = { email, source: 'v4-hero', consent: true, ad_id: adId, utm: { utm_source: 'meta', utm_content: pairId } };
  const saved = await send('/api/subscribe', lead);
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { ok: true, saved: 'loops', waitlist_id: contactId });
  assert.equal(contact.adId, adId);
  assert.equal(contact.pairId, pairId);
  assert.equal(contact.utmSource, 'meta');
  assert.equal(contact.subscribed, undefined);

  const untagged = await send('/api/subscribe', { email, source: 'v4-hero', consent: true, ad_id: ['invalid'] });
  assert.equal(untagged.status, 200);
  assert.equal(updates.at(-1).adId, undefined);
  assert.equal(contact.adId, adId);

  const conversion = { event: 'app_registered', user_id: 'app_user_42', verified_email: email,
    analytics_consent: true, event_id: '637a0ed1-ea5a-4549-9705-53efc7fd049b', occurred_at: '2026-12-28T12:00:00.000Z' };
  const path = '/api/waitlist/conversion';
  assert.equal((await send(path, conversion)).status, 401);
  assert.equal((await send(path, { ...conversion, analytics_consent: false }, fakeToken)).status, 204);
  assert.equal((await send(path, { ...conversion, verified_email: 'other@example.test' }, fakeToken)).status, 204);
  assert.deepEqual(events, []);
  assert.equal((await send(path, conversion, fakeToken)).status, 202);
  assert.equal((await send(path, { ...conversion, event: 'app_first_open',
    event_id: '9b06b640-7102-44af-8d83-71114ef83ead', occurred_at: '2026-12-28T12:10:00.000Z' }, fakeToken)).status, 202);
  assert.deepEqual(events.map(event => event.event), ['app_registered', 'app_first_open']);
  for (const event of events) {
    assert.equal(event.distinct_id, conversion.user_id);
    assert.equal(event.properties.waitlist_id, contactId);
    assert.equal(event.properties.ad_id, adId);
    assert.ok(!JSON.stringify(event).includes(email));
  }
  assert.equal(events[0].uuid, conversion.event_id);
  assert.equal(events[0].timestamp, conversion.occurred_at);
  failPostHog = true;
  assert.equal((await send(path, conversion, fakeToken)).status, 502);
});
