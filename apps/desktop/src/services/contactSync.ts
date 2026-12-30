import type {
  ContactAccountSummary,
  ContactRecord,
  ContactSyncStatus,
} from "@bridgeos/shared-types";

export interface ContactSyncAccumulator {
  syncId: string;
  totalFound: number;
  totalRawContacts?: number;
  totalBatches: number;
  batchesSeen: Set<number>;
  accounts: ContactAccountSummary[];
  byId: Map<string, ContactRecord>;
}

export interface ContactBatchPayload {
  syncId?: unknown;
  batchIndex?: unknown;
  totalBatches?: unknown;
  totalContacts?: unknown;
  totalRawContacts?: unknown;
  isComplete?: unknown;
  permissionDenied?: unknown;
  error?: unknown;
  contacts?: unknown;
  accounts?: unknown;
}

export function mergeContactBatch(
  prevAcc: ContactSyncAccumulator | null,
  payload: ContactBatchPayload,
): {
  accumulator: ContactSyncAccumulator | null;
  contacts: ContactRecord[] | null;
  status: ContactSyncStatus;
} {
  const syncId = typeof payload.syncId === "string" && payload.syncId ? payload.syncId : "legacy";
  const batchIndex = typeof payload.batchIndex === "number" ? payload.batchIndex : 0;
  const totalBatches =
    typeof payload.totalBatches === "number" && payload.totalBatches > 0 ? payload.totalBatches : 1;
  const incoming = Array.isArray(payload.contacts) ? (payload.contacts as ContactRecord[]) : [];
  const totalFound =
    typeof payload.totalContacts === "number" ? payload.totalContacts : incoming.length;
  const totalRawContacts =
    typeof payload.totalRawContacts === "number" ? payload.totalRawContacts : undefined;
  const isComplete =
    typeof payload.isComplete === "boolean"
      ? payload.isComplete
      : batchIndex + 1 >= totalBatches;
  const errMsg = typeof payload.error === "string" ? payload.error : undefined;

  if (payload.permissionDenied || errMsg) {
    return {
      accumulator: null,
      contacts: null,
      status: {
        syncId,
        state: "error",
        totalFound: 0,
        received: 0,
        batchesReceived: 1,
        totalBatches: 1,
        accounts: [],
        ...(errMsg ? { error: errMsg } : {}),
      },
    };
  }

  const incomingAccounts = Array.isArray(payload.accounts)
    ? (payload.accounts as ContactAccountSummary[])
    : undefined;

  let acc = prevAcc;
  if (!acc || acc.syncId !== syncId) {
    acc = {
      syncId,
      totalFound,
      ...(totalRawContacts != null ? { totalRawContacts } : {}),
      totalBatches,
      batchesSeen: new Set<number>(),
      accounts: incomingAccounts ?? [],
      byId: new Map<string, ContactRecord>(),
    };
  } else {
    acc.totalFound = Math.max(acc.totalFound, totalFound);
    acc.totalBatches = Math.max(acc.totalBatches, totalBatches);
    if (totalRawContacts != null) acc.totalRawContacts = totalRawContacts;
    if (incomingAccounts && incomingAccounts.length > 0) {
      acc.accounts = incomingAccounts;
    }
  }

  if (!acc.batchesSeen.has(batchIndex)) {
    acc.batchesSeen.add(batchIndex);
    for (const rec of incoming) {
      if (rec && typeof rec.id === "string") {
        acc.byId.set(rec.id, rec);
      }
    }
  }

  const accumulated = Array.from(acc.byId.values());
  const complete = acc.batchesSeen.size >= acc.totalBatches || (isComplete && acc.batchesSeen.size === acc.totalBatches);

  return {
    accumulator: acc,
    contacts: accumulated,
    status: {
      syncId,
      state: complete ? "complete" : "syncing",
      totalFound: Math.max(acc.totalFound, accumulated.length),
      ...(acc.totalRawContacts != null ? { totalRawContacts: acc.totalRawContacts } : {}),
      received: accumulated.length,
      batchesReceived: acc.batchesSeen.size,
      totalBatches: acc.totalBatches,
      accounts: acc.accounts,
    },
  };
}
