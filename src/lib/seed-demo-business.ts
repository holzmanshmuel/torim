/**
 * The demo business row and who may administer it: the testable half of
 * `scripts/seed-demo.ts` (split out for the same reason as `src/lib/reset-demo.ts`).
 *
 * The seed owns the demo business outright. On the public hosted demo the nightly job
 * runs `db:reset`, then `db:seed`, a few seconds apart. In that gap the slug is free, so
 * a signed-in visitor could create a business called "demo" through onboarding (or
 * rename their own business to it in settings). The seed then finds that row by slug.
 * If it only refreshed the fields it cares about, the visitor would keep their
 * membership and own the public demo until the next reset. So the seed takes the row
 * over: every setting goes back to the demo's own value or the schema default, and every
 * membership goes, except the one `SEED_OWNER_EMAIL` names.
 */
import { systemQuery, systemQueryOne } from './db';

export type DemoBusinessFields = {
  slug: string;
  name: string;
  nameHe: string;
  timezone: string;
  currency: string;
  callingCode: string;
  ownerWhatsapp: string;
};

/**
 * Create the demo business, or take back an existing row with the same slug. Returns
 * its id.
 *
 * Every column a business can change is set here: the demo's own values, or DEFAULT for
 * the booking-policy columns, so whatever a previous holder of the slug set is gone.
 */
export async function upsertDemoBusiness(fields: DemoBusinessFields): Promise<string> {
  const business = await systemQueryOne<{ id: string }>(
    // default_calling_code matters more than it looks: without it a visitor typing
    // "050-123-4567" on the demo page is rejected, because a local number cannot be
    // resolved to E.164 without knowing the country. The demo is the shop window.
    //
    // cancellation_window_min is 60 rather than the 24-hour default so the demo's
    // cancel flow actually works. Worth knowing WHY: if a business lets customers book
    // with less notice than its cancellation window, they can create a booking they
    // immediately cannot cancel online. Sensible for a real salon, terrible on a demo
    // where the first free slot is often today.
    //
    // confirm_new_customers is deliberately false here. It is a real feature — the
    // owner screening first-time customers — but on a demo it would greet every
    // visitor's booking with "the business will confirm", which reads as broken
    // rather than as a feature. Flip it to see that flow.
    `INSERT INTO torim.businesses
       (slug, name, name_he, timezone, default_locale, currency, default_calling_code,
        confirm_new_customers, cancellation_window_min, owner_whatsapp_phone)
     VALUES ($1, $2, $3, $4, 'en', $5, $6, false, 60, $7)
     ON CONFLICT (slug) DO UPDATE SET
       name = EXCLUDED.name,
       name_he = EXCLUDED.name_he,
       timezone = EXCLUDED.timezone,
       default_locale = EXCLUDED.default_locale,
       currency = EXCLUDED.currency,
       default_calling_code = EXCLUDED.default_calling_code,
       confirm_new_customers = EXCLUDED.confirm_new_customers,
       cancellation_window_min = EXCLUDED.cancellation_window_min,
       owner_whatsapp_phone = EXCLUDED.owner_whatsapp_phone,
       slot_granularity_min = DEFAULT,
       min_notice_min = DEFAULT,
       max_advance_days = DEFAULT,
       reminder_lead_min = DEFAULT,
       ask_customer_email = DEFAULT,
       max_future_bookings_per_customer = DEFAULT,
       updated_at = now()
     RETURNING id`,
    [
      fields.slug,
      fields.name,
      fields.nameHe,
      fields.timezone,
      fields.currency,
      fields.callingCode,
      fields.ownerWhatsapp,
    ],
  );
  if (!business) throw new Error('Business upsert returned no row.');
  return business.id;
}

/**
 * Remove every membership of the business that holds `slug`, except `keepUserId`'s (or
 * all of them when it is null). Returns how many were removed; 0 when no business holds
 * the slug yet.
 *
 * Keyed on the slug, not an id, so the seed can call it BEFORE it resets the row as well
 * as after: an owner's settings save checks the membership once, at the start of the
 * request, and then writes every setting (the slug included). Taking the memberships away
 * first means no newly started save can land on top of the reset.
 *
 * Access is read live from torim.memberships on every request (`authorize` in
 * src/lib/auth.ts), so a removed member loses the admin side at once, whatever their
 * session cookie still says.
 */
export async function takeOverDemoMemberships(
  slug: string,
  keepUserId: string | null,
): Promise<number> {
  const removed = await systemQuery<{ id: string }>(
    `DELETE FROM torim.memberships
      WHERE business_id IN (SELECT id FROM torim.businesses WHERE slug = $1)
        AND ($2::uuid IS NULL OR user_id <> $2::uuid)
      RETURNING id`,
    [slug, keepUserId],
  );
  return removed.length;
}
