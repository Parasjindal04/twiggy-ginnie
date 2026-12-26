import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { dishRecordSchema, restaurantRecordSchema } from '@twiggy/shared';
import { db, pool } from './index.js';
import { dishes, restaurants } from './schema.js';

const DATA_DIR = resolve(import.meta.dirname, '../../../../data/twiggy_genie_v1');

async function seed(): Promise<void> {
  console.log(`Reading dataset from ${DATA_DIR} ...`);

  const rawRestaurants = JSON.parse(
    readFileSync(resolve(DATA_DIR, 'restaurants.json'), 'utf8'),
  ) as unknown;
  const rawDishes = JSON.parse(
    readFileSync(resolve(DATA_DIR, 'dishes.json'), 'utf8'),
  ) as unknown;

  const parsedRestaurants = z.array(restaurantRecordSchema).parse(rawRestaurants);
  const parsedDishes = z.array(dishRecordSchema).parse(rawDishes);

  console.log(
    `Validated ${parsedRestaurants.length} restaurants and ${parsedDishes.length} dishes with Zod.`,
  );

  await db.transaction(async (tx) => {
    // Upsert restaurants preserving exact IDs (R001-R120) and raw descriptions (incl. prompt injections).
    for (const r of parsedRestaurants) {
      await tx
        .insert(restaurants)
        .values(r)
        .onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: r.name,
            city: r.city,
            cuisine: r.cuisine,
            description: r.description,
            lat: r.lat,
            lng: r.lng,
            rating: r.rating,
            open_hours: r.open_hours,
            is_open: r.is_open,
            price_band: r.price_band,
          },
        });
    }

    // Batch upsert dishes (3,000 rows in chunks of 200) preserving exact IDs (D0001-D3000).
    const chunkSize = 200;
    for (let i = 0; i < parsedDishes.length; i += chunkSize) {
      const chunk = parsedDishes.slice(i, i + chunkSize);
      await tx
        .insert(dishes)
        .values(chunk)
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurant_id: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            veg_type: sql`excluded.veg_type`,
            jain_friendly: sql`excluded.jain_friendly`,
            spice_level: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            price: sql`excluded.price`,
            prep_minutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }
  });

  // Ensure GIN index exists for allergens array queries.
  await pool.query(
    'CREATE INDEX IF NOT EXISTS dishes_allergens_gin_idx ON dishes USING GIN (allergens)',
  );

  console.log('Seed completed idempotently.');
}

seed()
  .catch((err: unknown) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
