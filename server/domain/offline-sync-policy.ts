export type OfflineSyncContext = {
  idempotencyKeyPresent: boolean;
  actorAndDeviceScoped: boolean;
  conflictResolutionConfigured: boolean;
  retrySafe: boolean;
  auditMetadataConfigured: boolean;
};

export function offlineSyncReadiness(context: OfflineSyncContext | null) {
  if (!context) return "BLOCKED" as const;
  return Object.values(context).every(Boolean) ? "READY" as const : "BLOCKED" as const;
}

export function assertOfflineSyncReady(context: OfflineSyncContext | null) {
  if (offlineSyncReadiness(context) !== "READY") throw new Error("Offline sync is not ready");
  return true as const;
}

/**
 * Entity types allowed through the generic sync stream. Deliberately narrow:
 * non-regulated service drafts and reference notes only. Regulated entities
 * (sales, prescriptions, invoices, inventory, clinical records) must go
 * through their own online-validated procedures, never generic sync.
 */
export const ALLOWED_SYNC_ENTITIES = [
  "customerCareDraft",
  "callCentreDraft",
  "catalogNote",
  "branchAnnouncement",
] as const;

export type AllowedSyncEntity = (typeof ALLOWED_SYNC_ENTITIES)[number];

export function isAllowedSyncEntity(entityType: string): entityType is AllowedSyncEntity {
  return (ALLOWED_SYNC_ENTITIES as readonly string[]).includes(entityType);
}
