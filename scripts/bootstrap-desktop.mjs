/**
 * Deprecated shim kept for old CMD packages: database migrations, seeding,
 * RBAC and account provisioning are owned by the MEDORA server bootstrap
 * (server/_core/embedded-database.ts) on first server start. There is no
 * separate desktop migrator and no default admin/admin account anymore.
 */
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
console.log("MEDORA server bootstrap owns migrations/seeding/accounts; nothing to do here.");
