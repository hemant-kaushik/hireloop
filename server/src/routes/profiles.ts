// Profiles (030): which job seeker a request is for, and the list / create API.
import { Router, type NextFunction, type Request, type Response } from "express";
import { checkProfile } from "../lib/profile.js";
import {
  createProfile, currentProfileId, DEFAULT_PROFILE, listProfileIds, profileExists, profileName, ProfileError, withProfile,
} from "../profiles/index.js";

/** The profile a request asks for: `X-Profile` header (the UI), else `?profile=`, else `default` (extension, scripts). */
export const requestedProfile = (req: Request): string | null => {
  const raw = req.get("x-profile") ?? (typeof req.query.profile === "string" ? req.query.profile : undefined);
  return raw ? raw.trim().toLowerCase() : null;
};

/** Runs the rest of the request as that profile. Unknown profile → 404, so nothing lands in the wrong place. */
export function profileMiddleware(req: Request, res: Response, next: NextFunction): void {
  const id = requestedProfile(req) ?? DEFAULT_PROFILE;
  if (!profileExists(id)) {
    res.status(404).json({ ok: false, error: `Unknown profile "${id}". Create it on Setup → Profiles, or pick another.` });
    return;
  }
  withProfile(id, () => next());
}

export const profilesRouter = Router();

const summary = (id: string) =>
  withProfile(id, () => ({ id, name: profileName(id), ready: checkProfile().ready, isDefault: id === DEFAULT_PROFILE }));

profilesRouter.get("/", (_req, res) => {
  res.json({ ok: true, current: currentProfileId(), profiles: listProfileIds().map(summary) });
});

profilesRouter.post("/", (req, res) => {
  try {
    const id = createProfile((req.body as { id?: unknown } | undefined)?.id);
    res.status(201).json({ ok: true, profile: summary(id) });
  } catch (err) {
    const status = err instanceof ProfileError ? err.status : 400;
    res.status(status).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});
