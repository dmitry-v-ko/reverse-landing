const updateContactUrl = 'https://app.loops.so/api/v1/contacts/update';
const contactIdPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const waitlistId = 'cmy1u8y5ucrp50kvcelpkhwpa';
// Update this version together with the waitlist checkbox text in public/index.html.
const consentVersion = '2026-12-28-read-only-beta-en';
const formSources = new Map([
  ['v4-hero', 'hero'],
  ['v4-closing', 'closing'],
]);
const attributionFields = {
  utm_source: 'utmSource',
  utm_medium: 'utmMedium',
  utm_campaign: 'utmCampaign',
  utm_content: 'utmContent',
  utm_term: 'utmTerm',
};

function waitlistContact(body) {
  const email = normalizeEmail(body?.email);
  if (!email) return { error: 'invalid_email' };
  if (body.consent !== true) return { error: 'consent_required' };
  const form = formSources.get(body.source);
  if (!form) return { error: 'invalid_source' };

  const source = process.env.VERCEL_ENV === 'preview' ? 'landing:crypto-safe-preview@revrs.ai' : 'landing:main@revrs.ai';
  const contact = {
    email,
    source,
    userGroup: 'reverse-waitlist',
    mailingLists: { [waitlistId]: true },
    landingVersion: 'main',
    landingForm: form,
    waitlistConsent: true,
    waitlistConsentAt: new Date().toISOString(),
    waitlistConsentVersion: consentVersion,
  };
  for (const [parameter, property] of Object.entries(attributionFields)) {
    const value = body.utm?.[parameter];
    if (typeof value === 'string' && value.trim()) contact[property] = value.trim().slice(0, 150);
  }
  if (/^p[a-p]{16}$/.test(contact.utmContent ?? '')) contact.pairId = contact.utmContent;
  if (typeof body.ad_id === 'string' && /^\d{16,20}$/.test(body.ad_id)) contact.adId = body.ad_id;
  return { contact };
}

function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

async function saveWaitlistContact(contact, apiKey, fetcher = fetch) {
  let response;
  try {
    response = await fetcher(updateContactUrl, {
      method: 'PUT',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      // Omitting `subscribed` preserves the contact's existing suppression status.
      body: JSON.stringify(contact),
    });
  } catch {
    throw new Error('request failed');
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const result = await response.json().catch(() => null);
  if (result?.success !== true) throw new Error('contact was not accepted');
  const id = result.id;
  return {
    ok: true,
    saved: 'loops',
    ...(typeof id === 'string' && contactIdPattern.test(id) ? { waitlist_id: id } : {}),
  };
}

async function findWaitlistContact(email, apiKey, fetcher = fetch) {
  const url = new URL('find', updateContactUrl);
  url.searchParams.set('email', email);
  const response = await fetcher(url.href, {
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!response.ok) throw new Error('Loops lookup failed');
  const contacts = await response.json();
  if (!Array.isArray(contacts)) throw new Error('Unexpected Loops lookup response');
  return contacts.find(contact => contact?.waitlistConsent === true && normalizeEmail(contact.email) === email &&
    typeof contact.id === 'string' && contactIdPattern.test(contact.id));
}

module.exports = { waitlistContact, saveWaitlistContact, normalizeEmail, findWaitlistContact };
