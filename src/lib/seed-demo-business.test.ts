/**
 * The demo seed takes the "demo" business back from whoever holds the slug, against a
 * real Postgres (HOLZMAN-542).
 *
 * The race it closes: on the hosted demo, `db:reset` and `db:seed` run a few seconds
 * apart. A signed-in visitor who onboards a business with the demo's slug in that gap
 * must not stay its owner once the seed has run.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemQuery, systemQueryOne } from './db';
import { takeOverDemoMemberships, upsertDemoBusiness, type DemoBusinessFields } from './seed-demo-business';
import { startTestTransaction, type TestDatabase } from './test-db';
import { createBusinessWithOwner, getMembership, upsertUserByGoogleSub } from './users';

let db: TestDatabase;

beforeAll(async () => {
  db = await startTestTransaction();
});

afterAll(async () => {
  await db.rollback();
});

// Its own slug, so the test never depends on whether this database holds a seeded "demo".
const FIELDS: DemoBusinessFields = {
  slug: 'demo-takeover-test',
  name: 'Lumen Beauty Studio',
  nameHe: 'סטודיו לומן',
  timezone: 'Asia/Jerusalem',
  currency: 'ILS',
  callingCode: '972',
  ownerWhatsapp: '+16465550109',
};

describe('the demo seed against a visitor who claimed the slug first', () => {
  it('keeps the business id but removes the visitor, resets their settings, and keeps the seed owner', async () => {
    const visitor = await upsertUserByGoogleSub({
      googleSub: 'seed-demo-visitor',
      email: 'visitor@example.test',
      name: 'Visitor',
    });
    const seedOwner = await upsertUserByGoogleSub({
      googleSub: 'seed-demo-owner',
      email: 'owner@example.test',
      name: 'Owner',
    });

    // The visitor onboards in the gap between reset and seed, the way /onboarding does.
    const claimedId = await createBusinessWithOwner({
      userId: visitor.id,
      slug: FIELDS.slug,
      name: 'Not the demo',
      timezone: 'UTC',
      currency: 'USD',
    });
    // ...and makes it unusable: settings the seed's old upsert never touched.
    await systemQuery(
      `UPDATE torim.businesses
          SET min_notice_min = 99999, max_advance_days = 1, default_locale = 'he',
              ask_customer_email = true, max_future_bookings_per_customer = 1
        WHERE id = $1`,
      [claimedId],
    );
    expect(await getMembership(visitor.id, claimedId)).not.toBeNull();

    const businessId = await upsertDemoBusiness(FIELDS);
    expect(businessId).toBe(claimedId);

    const removed = await takeOverDemoMemberships(businessId, seedOwner.id);
    expect(removed).toBe(1);
    expect(await getMembership(visitor.id, businessId)).toBeNull();

    const row = await systemQueryOne<Record<string, unknown>>(
      `SELECT name, timezone, currency, default_locale, min_notice_min, max_advance_days,
              ask_customer_email, max_future_bookings_per_customer, slot_granularity_min
         FROM torim.businesses WHERE id = $1`,
      [businessId],
    );
    expect(row).toEqual({
      name: FIELDS.name,
      timezone: FIELDS.timezone,
      currency: FIELDS.currency,
      default_locale: 'en',
      min_notice_min: 120,
      max_advance_days: 60,
      ask_customer_email: false,
      max_future_bookings_per_customer: 5,
      slot_granularity_min: 15,
    });

    // The seed owner (SEED_OWNER_EMAIL) is the one membership that survives a re-run.
    await systemQuery(
      `INSERT INTO torim.memberships (user_id, business_id, role) VALUES ($1, $2, 'owner')`,
      [seedOwner.id, businessId],
    );
    expect(await takeOverDemoMemberships(businessId, seedOwner.id)).toBe(0);
    expect(await getMembership(seedOwner.id, businessId)).not.toBeNull();
  });

  it('removes every membership when no seed owner is named', async () => {
    const businessId = await upsertDemoBusiness(FIELDS);
    const members = await systemQuery(`SELECT id FROM torim.memberships WHERE business_id = $1`, [
      businessId,
    ]);
    expect(members.length).toBeGreaterThan(0);

    expect(await takeOverDemoMemberships(businessId, null)).toBe(members.length);
    const left = await systemQuery(`SELECT id FROM torim.memberships WHERE business_id = $1`, [
      businessId,
    ]);
    expect(left).toHaveLength(0);
  });

  it('leaves other businesses\' memberships alone', async () => {
    const other = await upsertUserByGoogleSub({
      googleSub: 'seed-demo-bystander',
      email: 'bystander@example.test',
      name: 'Bystander',
    });
    const otherBusiness = await createBusinessWithOwner({
      userId: other.id,
      slug: 'not-the-demo-test',
      name: 'Bystander Salon',
      timezone: 'UTC',
      currency: 'USD',
    });
    const businessId = await upsertDemoBusiness(FIELDS);

    await takeOverDemoMemberships(businessId, null);
    expect(await getMembership(other.id, otherBusiness)).not.toBeNull();
  });
});
