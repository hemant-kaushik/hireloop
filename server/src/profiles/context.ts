// Which profile (job seeker) the current work is for (030). Set per request by the profile middleware and by
// background loops with withProfile(); read by config.profileDir, config.gmail and the db wrapper.
// No imports on purpose: config.ts and db/index.ts both depend on this file.

import { AsyncLocalStorage } from "node:async_hooks";

export const DEFAULT_PROFILE = "default";

const als = new AsyncLocalStorage<string>();

/** The profile of the current request / task; `default` outside any. */
export const currentProfileId = (): string => als.getStore() ?? DEFAULT_PROFILE;

/** Runs `fn` (and everything it awaits) as profile `id`. */
export function withProfile<T>(id: string, fn: () => T): T {
  return als.run(id, fn);
}

/** In-memory state kept separately for each profile (run state, timers, "already running" flags). */
export function perProfile<T>(init: () => T): () => T {
  const byId = new Map<string, T>();
  return () => {
    const id = currentProfileId();
    let v = byId.get(id);
    if (v === undefined) byId.set(id, (v = init()));
    return v;
  };
}
