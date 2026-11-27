// 032: GET JSON with a timeout and an honest User-Agent. Tests replace fetch with setFetchForTest (no network).

export class SourceError extends Error {
  constructor(readonly status: number | null, message: string) {
    super(message);
  }
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
let fetchImpl: Fetch | null = null;
/** For tests. */
export function setFetchForTest(f: Fetch | null): void {
  fetchImpl = f;
}

const USER_AGENT = "HireLoop/0.1 (personal job search tool; reads public job board APIs)";
const TIMEOUT_MS = 20_000;

/** The URL without secrets (api_key=…), for messages and logs. */
export const safeUrl = (url: string): string => url.replace(/([?&]api_key=)[^&]+/i, "$1***");

export async function getJSON(url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await (fetchImpl ?? fetch)(url, { headers: { Accept: "application/json", "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const msg = err instanceof Error ? (err.name === "TimeoutError" ? `no answer in ${TIMEOUT_MS / 1000} s` : err.message) : String(err);
    throw new SourceError(null, `${safeUrl(url)}: ${msg}`);
  }
  const body = await res.text();
  let json: unknown = null;
  try {
    json = body ? JSON.parse(body) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const apiError = json && typeof json === "object" && "error" in json ? String((json as { error: unknown }).error) : body.slice(0, 200);
    throw new SourceError(res.status, `${safeUrl(url)}: HTTP ${res.status}${apiError ? ` (${apiError})` : ""}`);
  }
  if (json === null) throw new SourceError(res.status, `${safeUrl(url)}: the answer isn't JSON`);
  return json;
}
