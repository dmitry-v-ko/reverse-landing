(() => {
  const utmKeys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
  const adIdPattern = /^\d{16,20}$/;
  const pairIdPattern = /^p[a-p]{16}$/;
  const waitlistIdPattern = /^[a-zA-Z0-9_-]{1,128}$/;
  const attributionStorage = 'reverse-attribution';
  const parameters = new URLSearchParams(location.search);
  const keys = [...utmKeys, 'ad_id'];
  const attribution = {};
  const copyAttribution = (read) => {
    for (const key of keys) {
      const value = read(key);
      if (typeof value === 'string' && value && (key !== 'ad_id' || adIdPattern.test(value))) {
        attribution[key] = value.slice(0, 150);
      }
    }
  };
  copyAttribution(key => parameters.get(key));
  try {
    if (keys.some(key => parameters.has(key))) {
      sessionStorage.setItem(attributionStorage, JSON.stringify(attribution));
    } else {
      const saved = JSON.parse(sessionStorage.getItem(attributionStorage));
      copyAttribution(key => saved?.[key]);
    }
  } catch {}
  const { ad_id: adId, ...utm } = attribution;
  window.reverseWaitlistAttribution = () => ({ utm: { ...utm }, ...(adId ? { ad_id: adId } : {}) });

  const consent = window.CookieConsent;
  if (!consent || !['revrs.ai', 'www.revrs.ai'].includes(location.hostname)) return;

  const consentStorage = 'reverse_site_analytics_consent';
  const trustedUtm = new Set([
    'meta', 'facebook', 'instagram', 'google', 'yandex', 'vk', 'telegram',
    'email', 'paid', 'cpc', 'social', 'organic', 'qa',
  ]);
  const analyticsUtmKeys = ['utm_source', 'utm_medium', 'utm_campaign'];
  const landingProperties = { client_id: 'reverse', environment: 'production', landing_version: 'main', $geoip_disable: true };
  for (const key of analyticsUtmKeys) {
    if (utm[key]) landingProperties[key] = trustedUtm.has(utm[key]) ? utm[key] : 'other';
  }
  if (pairIdPattern.test(utm.utm_content ?? '')) landingProperties.pair_id = utm.utm_content;
  if (adId) landingProperties.ad_id = adId;
  let analyticsEnabled = false;
  let pageViewCaptured = false;

  // The SDK can add URLs and campaign parameters outside our explicit event properties.
  function scrubUrls(properties) {
    for (const [key, value] of Object.entries(properties)) {
      if (/^\$?utm_/.test(key) && (!analyticsUtmKeys.includes(key) || (value !== 'other' && !trustedUtm.has(value)))) {
        delete properties[key];
      } else if (/^\$(?:initial_|session_entry_)/.test(key) &&
          !/^\$(?:initial_|session_entry_)(?:url|current_url|referrer|referring_domain|host|pathname)$/.test(key)) {
        delete properties[key];
      } else if (value && typeof value === 'object') {
        scrubUrls(value);
      } else if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
        properties[key] = /referrer/i.test(key)
          ? value.replace(/^(https?:\/\/[^/?#]*).*$/is, '$1')
          : value.replace(/[?#].*$/s, '');
      }
    }
  }

  function preparePostHogEvent(event) {
    if (!analyticsEnabled || !event || !['landing_view', 'lead_saved'].includes(event.event)) return null;
    scrubUrls(event);
    return event;
  }

  function clearPostHogStorage() {
    for (const storageName of ['localStorage', 'sessionStorage']) {
      try {
        const storage = window[storageName];
        for (let i = storage.length - 1; i >= 0; i--) {
          const key = storage.key(i);
          if (/^(?:__)?ph_/.test(key || '')) storage.removeItem(key);
        }
      } catch {}
    }
  }

  function applyConsent(analytics) {
    if (analytics === analyticsEnabled) return;
    analyticsEnabled = analytics;
    if (analytics) {
      if (!window.posthog) window.initializePostHog(preparePostHogEvent);
      window.posthog.opt_in_capturing({ captureEventName: false });
      if (!pageViewCaptured) {
        window.posthog.capture('landing_view', landingProperties);
        pageViewCaptured = true;
      }
    } else {
      if (window.posthog?.__loaded) {
        window.posthog.opt_out_capturing({ clear_persistence: true });
      } else if (window.posthog) {
        window.posthog.length = 0;
        window.posthog._i.length = 0;
        delete window.posthog;
        pageViewCaptured = false;
      }
      clearPostHogStorage();
    }
  }

  function syncBanner() {
    const analytics = consent.acceptedCategory('analytics');
    try {
      localStorage.setItem(consentStorage, JSON.stringify(analytics));
    } catch {
      applyConsent(false);
      return;
    }
    applyConsent(analytics);
  }

  function honorWithdrawal() {
    try {
      applyConsent(analyticsEnabled && localStorage.getItem(consentStorage) === 'true');
    } catch {
      applyConsent(false);
    }
  }

  window.addEventListener('storage', event => {
    if (event.key === consentStorage || event.key === null) honorWithdrawal();
  });
  window.addEventListener('pageshow', honorWithdrawal);
  window.addEventListener('reverse:lead-saved', event => {
    honorWithdrawal();
    if (!analyticsEnabled) return;
    const { source, waitlistId } = event.detail;
    const properties = { ...landingProperties, source };
    if (typeof waitlistId === 'string' && waitlistIdPattern.test(waitlistId)) properties.waitlist_id = waitlistId;
    window.posthog.capture('lead_saved', properties);
  });

  // Bar and preferences from GxG Landings Engine's ReVerse profile.
  consent.run({
    cookie: { name: 'reverse_site_consent', domain: '' },
    guiOptions: {
      consentModal: { layout: 'bar inline', position: 'bottom', equalWeightButtons: true, flipButtons: false },
      preferencesModal: { layout: 'box', equalWeightButtons: true, flipButtons: false },
    },
    disablePageInteraction: false,
    categories: {
      necessary: { enabled: true, readOnly: true },
      analytics: {},
    },
    onConsent: syncBanner,
    onChange: syncBanner,
    language: {
      default: 'en',
      translations: {
        en: {
          consentModal: {
            title: 'We use cookies',
            description: 'We use analytics cookies only with your consent. You can change your choice at any time in “Cookie Settings”.',
            acceptAllBtn: 'Accept all',
            acceptNecessaryBtn: 'Reject all',
            showPreferencesBtn: 'Manage preferences',
          },
          preferencesModal: {
            title: 'Cookie preferences',
            acceptAllBtn: 'Accept all',
            acceptNecessaryBtn: 'Reject all',
            savePreferencesBtn: 'Save preferences',
            closeIconLabel: 'Close',
            sections: [
              { title: 'Strictly necessary', description: 'Stores your cookie choice in this browser.', linkedCategory: 'necessary' },
              { title: 'Analytics', description: 'Counts visits and completed sign-ups with PostHog on EU servers. PostHog uses a random browser ID.', linkedCategory: 'analytics' },
              {
                title: 'Change or withdraw',
                description: 'Use “Cookie Settings” next to “Cookies Policy” in the footer. Read our <a class="cc__link" href="/cookies">Cookies Policy</a>.',
              },
            ],
          },
        },
      },
    },
  });

  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-cookie-settings]')) consent.showPreferences();
  });
})();
