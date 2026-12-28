# Paid acquisition from landing to app

Both landing systems send Meta’s `ad_id` and the creative’s `pair_id` to PostHog after analytics consent. After Loops accepts the form, `lead_saved` includes `waitlist_id`, the ID returned by the reVerse Loops contact upsert. The main site also keeps the first valid ad ID in its existing PostgreSQL lead record when `DATABASE_URL` is configured. A later untagged form does not clear the paid attribution in Loops.

## Connect the app backend

Deploy the site with `LOOPS_API_KEY_REVERSE` for the reVerse audience, `POSTHOG_PROJECT_KEY` for EU project 371221, and a dedicated `REVERSE_APP_EVENTS_TOKEN` shared with the app backend. Keep the token and Loops key on the server. The browser uses the project's public ingestion key and never receives either server credential.

After an account is created and its email is verified, enqueue `app_registered`. Enqueue `app_first_open` after the first successful authenticated app session. These hooks belong to the app backend. Give each stage a unique, stable event UUID and the original transition timestamp. Reuse both on retry. Call this endpoint from the app backend or its outbox worker after the account transition commits, with the current analytics consent from the app.

```http
POST /api/waitlist/conversion
Authorization: Bearer <REVERSE_APP_EVENTS_TOKEN>
Content-Type: application/json

{
  "event": "app_registered",
  "user_id": "user_123",
  "verified_email": "person@example.test",
  "analytics_consent": true,
  "event_id": "637a0ed1-ea5a-4549-9705-53efc7fd049b",
  "occurred_at": "2026-12-28T12:00:00.000Z"
}
```

Use the same account ID for registration and first open. The service looks up the verified email in the reVerse audience and sends the account ID and the waitlist ID to the same EU project as the landing. The email is used only for the Loops lookup. Existing contacts without a recorded waitlist consent are skipped. Keep the verified waitlist email on both events if the account supports changing its email in between.

- `202` means PostHog accepted the request and the API returns `waitlist_id`.
- `204` means there was no matching waitlist record or analytics consent was absent.
- `502` means delivery failed. Retry with the same event UUID and timestamp.
- `503` means the server configuration is incomplete.

## Read the funnel

Open [reVerse — Meta ad to first app open](https://eu.posthog.com/project/371221/insights/IaXyeTxP) in PostHog project 371221. The [SQL source](waitlist-funnel.sql) counts consenting visitors, Loops waitlist contacts, registered accounts, and first authenticated app sessions per ad. It joins the browser events on their PostHog ID, the waitlist and registration on the Loops contact ID, and registration and first open on the app account ID. Each stage must follow the previous one. Historic `lead_saved` events recorded without `waitlist_id` have no app join key.
