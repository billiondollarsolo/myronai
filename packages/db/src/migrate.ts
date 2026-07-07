import { migrate } from "drizzle-orm/postgres-js/migrator";
import { getDb, closeDb } from "./client.js";

async function main() {
  const db = getDb();
  console.log("Running migrations...");
  await migrate(db, { migrationsFolder: "./drizzle" });
  console.log("✓ Migrations complete");
  await closeDb();
  process.exit(0);
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
