export type OfflineDraft = {
  id: string;
  idempotencyKey: string;
  module: string;
  payload: unknown;
  regulated: boolean;
  createdAt: number;
  status?: "queued" | "syncing" | "conflict" | "failed";
  conflictReason?: string;
  lastError?: string;
  lastAttemptAt?: number;
  attempts?: number;
};

type StoredDraft = Omit<OfflineDraft, "payload"> & {
  /** Legacy plaintext payload (pre-encryption drafts, non-sensitive only). */
  payload?: unknown;
  /** AES-GCM ciphertext of the JSON payload, base64. Present on all new drafts. */
  encryptedPayload?: { iv: string; data: string };
};

const DB_NAME = "bdf-pharma-offline";
const DB_VERSION = 2;
const STORE_NAME = "drafts";
const KEY_STORE_NAME = "keys";
const DEVICE_KEY_ID = "device-aes-gcm-key";
/**
 * Keys that must never be queued offline, even encrypted: clinical data and
 * secrets stay online-only per the regulated-flow policy. Contact fields
 * (phone/email/address/name) are allowed because every new draft payload is
 * AES-GCM encrypted at rest with a non-extractable device key.
 */
const BLOCKED_KEY_PATTERN = /(?:patient|patientid|mrn|medicalrecord|nationalid|identity|prescription|diagnosis|icd|lab|laboratory|radiology|insurance|claim|password|token|secret|otp|dob|birth|ssn|healthid)/i;
const MAX_OFFLINE_PAYLOAD_BYTES = 64_000;

function makeKey() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("indexeddb-unavailable"));
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: "id" });
      if (!db.objectStoreNames.contains(KEY_STORE_NAME)) db.createObjectStore(KEY_STORE_NAME, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("indexeddb-open-failed"));
  });
}

function hasBlockedKey(value: unknown, seen = new Set<unknown>()): boolean {
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some(item => hasBlockedKey(item, seen));
  return Object.entries(value).some(([key, nested]) => BLOCKED_KEY_PATTERN.test(key) || hasBlockedKey(nested, seen));
}

export function isOfflinePayloadSafe(payload: unknown): boolean {
  try {
    const encoded = JSON.stringify(payload);
    return encoded !== undefined && new TextEncoder().encode(encoded).byteLength <= MAX_OFFLINE_PAYLOAD_BYTES && !hasBlockedKey(payload);
  } catch {
    return false;
  }
}

export function canQueueOfflineDraft(draft: Pick<OfflineDraft, "regulated" | "payload">): boolean {
  return draft.regulated === false && isOfflinePayloadSafe(draft.payload);
}

// --- Encryption at rest (AES-GCM, non-extractable device key) ---

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function generateDeviceKey(): Promise<CryptoKey> {
  return globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function encryptPayload(key: CryptoKey, payload: unknown): Promise<{ iv: string; data: string }> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertext = await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  return { iv: toBase64(iv), data: toBase64(new Uint8Array(ciphertext)) };
}

export async function decryptPayload(key: CryptoKey, encrypted: { iv: string; data: string }): Promise<unknown> {
  const plaintext = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(encrypted.iv) as BufferSource },
    key,
    fromBase64(encrypted.data) as BufferSource,
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
}

async function getOrCreateDeviceKey(db: IDBDatabase): Promise<CryptoKey> {
  const existing = await new Promise<CryptoKey | undefined>((resolve, reject) => {
    const request = db.transaction(KEY_STORE_NAME, "readonly").objectStore(KEY_STORE_NAME).get(DEVICE_KEY_ID);
    request.onsuccess = () => resolve((request.result as { key?: CryptoKey } | undefined)?.key);
    request.onerror = () => reject(request.error ?? new Error("device-key-read-failed"));
  });
  if (existing) return existing;
  const key = await generateDeviceKey();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(KEY_STORE_NAME, "readwrite").objectStore(KEY_STORE_NAME).put({ id: DEVICE_KEY_ID, key });
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("device-key-persist-failed"));
  });
  return key;
}

/**
 * Production offline persistence is IndexedDB-only; Web Storage is never used
 * for draft payloads. Payloads are AES-GCM encrypted at rest.
 */
export async function enqueueOfflineDraft(draft: Omit<OfflineDraft, "id" | "createdAt">): Promise<OfflineDraft> {
  if (!canQueueOfflineDraft(draft)) throw new Error("regulated-or-sensitive-offline-draft-blocked");
  const idempotencyKey = draft.idempotencyKey || makeKey();
  const item: OfflineDraft = { ...draft, id: idempotencyKey, idempotencyKey, createdAt: Date.now(), status: "queued", attempts: 0 };
  const db = await openDb();
  try {
    const key = await getOrCreateDeviceKey(db);
    const encryptedPayload = await encryptPayload(key, item.payload);
    const stored: StoredDraft = { ...item, payload: undefined, encryptedPayload };
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).put(stored);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error ?? new Error("draft-persist-failed"));
    });
  } finally {
    db.close();
  }
  return item;
}

function isStoredDraftShape(item: unknown): item is StoredDraft {
  if (!item || typeof item !== "object") return false;
  const draft = item as Partial<StoredDraft>;
  if (draft.regulated !== false || typeof draft.id !== "string" || typeof draft.idempotencyKey !== "string") return false;
  if (draft.encryptedPayload) return typeof draft.encryptedPayload.iv === "string" && typeof draft.encryptedPayload.data === "string";
  return isOfflinePayloadSafe(draft.payload);
}

export async function listOfflineDrafts(): Promise<OfflineDraft[]> {
  return listDurableOfflineDrafts();
}

export async function removeOfflineDraft(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("draft-remove-failed"));
  });
  db.close();
}

export async function listDurableOfflineDrafts(): Promise<OfflineDraft[]> {
  const db = await openDb();
  try {
    const stored = await new Promise<unknown[]>((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
      request.onsuccess = () => resolve(request.result as unknown[]);
      request.onerror = () => reject(request.error ?? new Error("draft-list-failed"));
    });
    const shaped = stored.filter(isStoredDraftShape);
    const unsafeIds = stored
      .filter(item => !isStoredDraftShape(item))
      .map(item => (item as Partial<StoredDraft>).id)
      .filter((id): id is string => typeof id === "string");
    const drafts: OfflineDraft[] = [];
    let deviceKey: CryptoKey | null = null;
    for (const item of shaped) {
      if (item.encryptedPayload) {
        try {
          deviceKey ??= await getOrCreateDeviceKey(db);
          const payload = await decryptPayload(deviceKey, item.encryptedPayload);
          if (!isOfflinePayloadSafe(payload)) { unsafeIds.push(item.id); continue; }
          const { encryptedPayload: _enc, ...rest } = item;
          drafts.push({ ...rest, payload });
        } catch {
          // Undecryptable (key rotated/lost): drop rather than surface garbage.
          unsafeIds.push(item.id);
        }
      } else {
        drafts.push(item as OfflineDraft);
      }
    }
    if (unsafeIds.length > 0) {
      await new Promise<void>((resolve, reject) => {
        const store = db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME);
        unsafeIds.forEach(id => store.delete(id));
        store.transaction.oncomplete = () => resolve();
        store.transaction.onerror = () => reject(store.transaction.error ?? new Error("draft-cleanup-failed"));
      });
    }
    return drafts.sort((a, b) => a.createdAt - b.createdAt);
  } finally {
    db.close();
  }
}

export async function updateOfflineDraft(id: string, patch: Pick<OfflineDraft, "status" | "conflictReason" | "lastError" | "lastAttemptAt" | "attempts">): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const get = store.get(id);
    get.onsuccess = () => {
      if (!get.result || !isStoredDraftShape(get.result)) {
        reject(new Error("draft-not-found-or-unsafe"));
        return;
      }
      store.put({ ...get.result, ...patch });
    };
    get.onerror = () => reject(get.error ?? new Error("draft-update-read-failed"));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("draft-update-failed"));
  });
  db.close();
}

export async function markOfflineDraftConflict(id: string, reason: string): Promise<void> {
  await updateOfflineDraft(id, { status: "conflict", conflictReason: reason, lastError: reason, lastAttemptAt: Date.now() });
}
