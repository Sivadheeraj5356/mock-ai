import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import * as schema from './schema'

// Server-only. Never prefix this env var with NEXT_PUBLIC_ and never import
// this module from a client component: the connection string carries the
// database password.
let db;
export function getDb() {
  if (!db) {
    if (!process.env.DRIZZLE_DB_URL) throw new Error("Database unavailable");
    db = drizzle(neon(process.env.DRIZZLE_DB_URL), { schema });
  }
  return db;
}
