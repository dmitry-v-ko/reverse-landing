WITH
    landing AS (
        SELECT distinct_id, toString(properties.ad_id) AS ad_id, min(timestamp) AS landed_at
        FROM events
        WHERE event = 'landing_view'
          AND timestamp >= now() - INTERVAL 90 DAY
          AND match(toString(properties.ad_id), '^[0-9]{16,20}$')
          AND coalesce(toString(properties.utm_source), '') != 'qa'
        GROUP BY distinct_id, ad_id
    ),
    waitlisted AS (
        SELECT distinct_id, toString(properties.ad_id) AS ad_id,
               toString(properties.waitlist_id) AS waitlist_id, min(timestamp) AS waitlisted_at
        FROM events
        WHERE event = 'lead_saved'
          AND timestamp >= now() - INTERVAL 90 DAY
          AND notEmpty(toString(properties.waitlist_id))
          AND coalesce(toString(properties.utm_source), '') != 'qa'
        GROUP BY distinct_id, ad_id, waitlist_id
    ),
    registered AS (
        SELECT distinct_id AS user_id, toString(properties.ad_id) AS ad_id,
               toString(properties.waitlist_id) AS waitlist_id, min(timestamp) AS registered_at
        FROM events
        WHERE event = 'app_registered' AND timestamp >= now() - INTERVAL 90 DAY
        GROUP BY user_id, ad_id, waitlist_id
    ),
    opened AS (
        SELECT distinct_id AS user_id, toString(properties.waitlist_id) AS waitlist_id,
               min(timestamp) AS opened_at
        FROM events
        WHERE event = 'app_first_open' AND timestamp >= now() - INTERVAL 90 DAY
        GROUP BY user_id, waitlist_id
    )
SELECT
    landing.ad_id AS ad_id,
    uniqExact(landing.distinct_id) AS landing_visitors,
    uniqExactIf(waitlisted.waitlist_id, notEmpty(waitlisted.waitlist_id) AND waitlisted.waitlisted_at >= landing.landed_at) AS waitlist_contacts,
    uniqExactIf(registered.user_id, notEmpty(registered.user_id) AND waitlisted.waitlisted_at >= landing.landed_at
        AND registered.registered_at >= waitlisted.waitlisted_at) AS registrations,
    uniqExactIf(opened.user_id, notEmpty(opened.user_id) AND waitlisted.waitlisted_at >= landing.landed_at
        AND registered.registered_at >= waitlisted.waitlisted_at AND opened.opened_at >= registered.registered_at) AS first_app_opens
FROM landing
LEFT JOIN waitlisted ON waitlisted.distinct_id = landing.distinct_id AND waitlisted.ad_id = landing.ad_id
LEFT JOIN registered ON registered.waitlist_id = waitlisted.waitlist_id AND registered.ad_id = waitlisted.ad_id
LEFT JOIN opened ON opened.waitlist_id = registered.waitlist_id AND opened.user_id = registered.user_id
GROUP BY landing.ad_id
ORDER BY registrations DESC, waitlist_contacts DESC, landing_visitors DESC
