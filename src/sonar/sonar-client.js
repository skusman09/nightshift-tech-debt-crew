const ISSUES_PATH = "/api/issues/search";
const HOTSPOTS_PATH = "/api/hotspots/search";
const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const HOTSPOT_LIMIT = 20;
const REQUEST_TIMEOUT_MS = 30000;
const MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_AFTER_MS = 30000;
const MIN_BACKOFF_MS = 1000;
const RETRY_AFTER_CAP_MS = 120000;
const JITTER_LOW = 0.8;
const JITTER_SPAN = 0.4;
const MS_PER_SECOND = 1000;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Error raised for any SonarQube Cloud request that cannot be completed. */
export class SonarError extends Error {
  constructor(message, { status = 0 } = {}) {
    super(message);
    this.name = "SonarError";
    this.status = status;
  }
}

function buildUrl(base, path, params) {
  const url = new URL(`${base}${path}`);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(name, String(value));
    }
  }
  return url.toString();
}

function stripProjectPrefix(component, projectKey) {
  const prefix = `${projectKey}:`;
  return typeof component === "string" && component.startsWith(prefix)
    ? component.slice(prefix.length)
    : String(component ?? "");
}

function normalizeIssue(raw, projectKey) {
  const line = Number.isInteger(raw.line) ? raw.line : 0;
  const file = stripProjectPrefix(raw.component, projectKey);
  const rule = typeof raw.rule === "string" ? raw.rule : "unknown";
  return {
    key: `sonar:${rule}:${file}:${line}`,
    source: "sonar",
    rule,
    message: typeof raw.message === "string" ? raw.message : "",
    file,
    line,
    severity: (typeof raw.severity === "string" ? raw.severity : "INFO").toLowerCase(),
    type: typeof raw.type === "string" ? raw.type : "CODE_SMELL",
    safe: false,
    reason: "",
  };
}

function retryAfterMs(response) {
  const seconds = Number(response.headers.get("retry-after"));
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * MS_PER_SECOND;
  }
  return DEFAULT_RETRY_AFTER_MS;
}

function jittered(baseMs, random) {
  const clamped = Math.max(baseMs, MIN_BACKOFF_MS) * (JITTER_LOW + random() * JITTER_SPAN);
  return Math.min(clamped, RETRY_AFTER_CAP_MS);
}

/**
 * SonarQube Cloud (SonarCloud) web API client for open issues and review
 * hotspots. Bearer-token authentication, bounded paging, and 429 Retry-After
 * backoff with jitter so an overnight shift never hammers the API.
 *
 * `fetchImpl`, `sleep` and `random` are injected for deterministic tests.
 *
 * @param {{ url: string, token: string, organization?: string, projectKey: string }} sonarConfig
 */
export function createSonarClient(
  sonarConfig,
  { fetchImpl = globalThis.fetch, sleep = defaultSleep, random = Math.random } = {}
) {
  if (!sonarConfig.token) {
    throw new SonarError("SONAR_TOKEN is not set");
  }
  const headers = { authorization: `Bearer ${sonarConfig.token}` };
  const organization = sonarConfig.organization || undefined;
  const { projectKey, url } = sonarConfig;

  async function requestOnce(requestUrl) {
    const response = await fetchImpl(requestUrl, {
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 429) {
      return { retry: true, retryAfterMs: retryAfterMs(response) };
    }
    if (!response.ok) {
      throw new SonarError(`SonarQube Cloud request failed with HTTP ${response.status}`, {
        status: response.status,
      });
    }
    return { retry: false, json: await response.json() };
  }

  async function request(requestUrl) {
    for (let attempt = 1; ; attempt += 1) {
      const outcome = await requestOnce(requestUrl);
      if (!outcome.retry) {
        return outcome.json;
      }
      if (attempt >= MAX_ATTEMPTS) {
        throw new SonarError("SonarQube Cloud rate limit (HTTP 429) persisted after retries", {
          status: 429,
        });
      }
      await sleep(jittered(outcome.retryAfterMs, random));
    }
  }

  /** All open issues of the configured project, capped at 1000 across pages. */
  async function fetchOpenIssues() {
    const issues = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const requestUrl = buildUrl(url, ISSUES_PATH, {
        components: projectKey,
        organization,
        issueStatuses: "OPEN",
        ps: PAGE_SIZE,
        p: page,
      });
      const json = await request(requestUrl);
      const batch = Array.isArray(json.issues)
        ? json.issues.map((raw) => normalizeIssue(raw, projectKey))
        : [];
      issues.push(...batch);
      const total = typeof json.paging?.total === "number" ? json.paging.total : issues.length;
      if (batch.length === 0 || issues.length >= total) {
        break;
      }
    }
    return issues;
  }

  /** Up to 20 security hotspots pending review; never auto-fixed, reported for humans. */
  async function fetchHotspots() {
    const requestUrl = buildUrl(url, HOTSPOTS_PATH, {
      projectKey,
      organization,
      status: "TO_REVIEW",
      ps: HOTSPOT_LIMIT,
      p: 1,
    });
    const json = await request(requestUrl);
    const hotspots = Array.isArray(json.hotspots) ? json.hotspots : [];
    return hotspots.map((raw, index) => ({
      key: `sonar-hotspot:${typeof raw.key === "string" ? raw.key : index}`,
      source: "sonar",
      rule: typeof raw.rule === "string" ? raw.rule : "unknown",
      message: typeof raw.message === "string" ? raw.message : "",
      file: stripProjectPrefix(raw.component, projectKey),
      line: Number.isInteger(raw.line) ? raw.line : 0,
      severity: "major",
      type: "SECURITY_HOTSPOT",
      safe: false,
      reason: "",
    }));
  }

  return { fetchOpenIssues, fetchHotspots };
}
