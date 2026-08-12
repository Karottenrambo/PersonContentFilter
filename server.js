import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PUBLIC_DIR = join(ROOT, "public");
const PORT = Number(process.env.PORT || 3000);

const session = {
  oauthState: null,
  oauthStateCreatedAt: 0,
  accessToken: null,
  refreshToken: null,
  expiresAt: 0,
  scope: "",
};

const config = {
  clientId: process.env.REDDIT_CLIENT_ID || "",
  clientSecret: process.env.REDDIT_CLIENT_SECRET || "",
  redirectUri:
    process.env.REDDIT_REDIRECT_URI ||
    `http://127.0.0.1:${PORT}/oauth/callback`,
  userAgent:
    process.env.REDDIT_USER_AGENT ||
    "desktop:frontier-feed-access-check:v0.1.0 (by /u/your_username)",
};

const SCOPES = ["identity", "read", "mysubreddits"];
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function json(res, status, body) {
  res.writeHead(status, JSON_HEADERS);
  res.end(JSON.stringify(body));
}

function safeEqual(left, right) {
  const a = Buffer.from(left || "");
  const b = Buffer.from(right || "");
  return a.length === b.length && timingSafeEqual(a, b);
}

function publicStatus() {
  return {
    configured: Boolean(config.clientId && config.clientSecret),
    clientId: config.clientId
      ? `${config.clientId.slice(0, 4)}…${config.clientId.slice(-3)}`
      : "",
    redirectUri: config.redirectUri,
    userAgent: config.userAgent,
    scopes: SCOPES,
    connected: Boolean(session.accessToken),
    tokenExpiresAt: session.expiresAt || null,
    grantedScopes: session.scope ? session.scope.split(" ") : [],
    hasRefreshToken: Boolean(session.refreshToken),
  };
}

async function readBody(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 100_000) throw new Error("Request body is too large");
  }
  return body ? JSON.parse(body) : {};
}

async function tokenRequest(parameters) {
  const credentials = Buffer.from(
    `${config.clientId}:${config.clientSecret}`,
  ).toString("base64");
  const response = await fetch("https://www.reddit.com/api/v1/access_token", {
    method: "POST",
    headers: {
      authorization: `Basic ${credentials}`,
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": config.userAgent,
    },
    body: new URLSearchParams(parameters),
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 1000) };
  }
  if (!response.ok || data.error) {
    const error = new Error(
      `Token exchange failed (${response.status}): ${data.error || data.raw || "unknown error"}`,
    );
    error.status = response.status || 502;
    error.details = data;
    throw error;
  }
  return data;
}

function saveToken(data) {
  session.accessToken = data.access_token;
  session.refreshToken = data.refresh_token || session.refreshToken;
  session.expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
  session.scope = data.scope || session.scope;
}

async function ensureToken() {
  if (!session.accessToken) {
    const error = new Error("Connect Reddit first");
    error.status = 401;
    throw error;
  }
  if (Date.now() < session.expiresAt - 60_000) return;
  if (!session.refreshToken) {
    session.accessToken = null;
    const error = new Error("The access token expired; reconnect Reddit");
    error.status = 401;
    throw error;
  }
  saveToken(
    await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: session.refreshToken,
    }),
  );
}

function extractDiagnostics(response, startedAt) {
  return {
    status: response.status,
    statusText: response.statusText,
    durationMs: Date.now() - startedAt,
    rateLimit: {
      used: response.headers.get("x-ratelimit-used"),
      remaining: response.headers.get("x-ratelimit-remaining"),
      resetSeconds: response.headers.get("x-ratelimit-reset"),
    },
    requestId:
      response.headers.get("x-reddit-loid") ||
      response.headers.get("x-request-id") ||
      null,
  };
}

async function redditGet(path) {
  await ensureToken();
  const startedAt = Date.now();
  const response = await fetch(`https://oauth.reddit.com${path}`, {
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      "user-agent": config.userAgent,
    },
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 2000) };
  }
  const diagnostics = extractDiagnostics(response, startedAt);
  if (!response.ok) {
    const error = new Error(
      `Reddit returned ${response.status} ${response.statusText}`,
    );
    error.status = response.status;
    error.details = { diagnostics, response: data };
    throw error;
  }
  return { data, diagnostics };
}

function summarizeListing(listing) {
  return {
    after: listing?.data?.after || null,
    count: listing?.data?.children?.length || 0,
    items: (listing?.data?.children || []).map(({ data }) => ({
      id: data.id,
      name: data.display_name || data.name,
      title: data.title,
      subreddit: data.subreddit_name_prefixed || data.subreddit,
      author: data.author,
      score: data.score,
      over18: data.over_18,
      createdUtc: data.created_utc,
      permalink: data.permalink
        ? `https://www.reddit.com${data.permalink}`
        : null,
      url: data.url,
    })),
  };
}

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/status") {
    return json(res, 200, publicStatus());
  }

  if (req.method === "POST" && url.pathname === "/api/config") {
    const body = await readBody(req);
    config.clientId = String(body.clientId || "").trim();
    config.clientSecret = String(body.clientSecret || "").trim();
    config.redirectUri = String(body.redirectUri || config.redirectUri).trim();
    config.userAgent = String(body.userAgent || "").trim();
    if (!config.clientId || !config.clientSecret || !config.redirectUri) {
      return json(res, 400, { error: "Client ID, client secret, and redirect URI are required" });
    }
    if (!/^https?:\/\//.test(config.redirectUri)) {
      return json(res, 400, { error: "Redirect URI must be an http(s) URL" });
    }
    if (!config.userAgent || !config.userAgent.includes("/u/")) {
      return json(res, 400, { error: "Use a descriptive User-Agent containing your /u/username" });
    }
    session.accessToken = null;
    session.refreshToken = null;
    return json(res, 200, publicStatus());
  }

  if (req.method === "GET" && url.pathname === "/api/oauth/start") {
    if (!config.clientId || !config.clientSecret) {
      return json(res, 400, { error: "Configure the Reddit client first" });
    }
    session.oauthState = randomBytes(24).toString("base64url");
    session.oauthStateCreatedAt = Date.now();
    const authorizeUrl = new URL("https://www.reddit.com/api/v1/authorize");
    authorizeUrl.search = new URLSearchParams({
      client_id: config.clientId,
      response_type: "code",
      state: session.oauthState,
      redirect_uri: config.redirectUri,
      duration: "permanent",
      scope: SCOPES.join(" "),
    });
    return json(res, 200, { authorizeUrl: authorizeUrl.toString() });
  }

  if (req.method === "POST" && url.pathname === "/api/disconnect") {
    session.accessToken = null;
    session.refreshToken = null;
    session.expiresAt = 0;
    session.scope = "";
    return json(res, 200, publicStatus());
  }

  if (req.method === "GET" && url.pathname === "/api/test/identity") {
    const result = await redditGet("/api/v1/me");
    const { name, id, created_utc, total_karma, verified, has_verified_email } = result.data;
    return json(res, 200, {
      ok: true,
      diagnostics: result.diagnostics,
      result: { name, id, createdUtc: created_utc, totalKarma: total_karma, verified, hasVerifiedEmail: has_verified_email },
    });
  }

  if (req.method === "GET" && url.pathname === "/api/test/subscriptions") {
    const result = await redditGet("/subreddits/mine/subscriber?limit=25&raw_json=1");
    return json(res, 200, { ok: true, diagnostics: result.diagnostics, result: summarizeListing(result.data) });
  }

  if (req.method === "GET" && url.pathname === "/api/test/home") {
    const result = await redditGet("/best?limit=10&raw_json=1");
    return json(res, 200, { ok: true, diagnostics: result.diagnostics, result: summarizeListing(result.data) });
  }

  if (req.method === "GET" && url.pathname === "/api/test/subreddit") {
    const subreddit = String(url.searchParams.get("name") || "").trim();
    if (!/^[A-Za-z0-9_]{2,21}$/.test(subreddit)) {
      return json(res, 400, { error: "Enter a valid subreddit name without r/" });
    }
    const result = await redditGet(`/r/${encodeURIComponent(subreddit)}/hot?limit=10&raw_json=1`);
    return json(res, 200, { ok: true, diagnostics: result.diagnostics, result: summarizeListing(result.data) });
  }

  return json(res, 404, { error: "Not found" });
}

async function handleCallback(res, url) {
  const errorName = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const stateExpired = Date.now() - session.oauthStateCreatedAt > 10 * 60_000;
  if (errorName) {
    res.writeHead(302, { location: `/?oauth=error&message=${encodeURIComponent(errorName)}` });
    return res.end();
  }
  if (!code || stateExpired || !safeEqual(state, session.oauthState)) {
    res.writeHead(302, { location: "/?oauth=error&message=Invalid%20or%20expired%20OAuth%20state" });
    return res.end();
  }
  session.oauthState = null;
  saveToken(
    await tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: config.redirectUri,
    }),
  );
  res.writeHead(302, { location: "/?oauth=success" });
  res.end();
}

async function serveStatic(res, pathname) {
  const requested = pathname === "/" ? "index.html" : pathname.slice(1);
  const clean = normalize(requested).replace(/^(\.\.(\/|\\|$))+/, "");
  const filePath = join(PUBLIC_DIR, clean);
  if (!filePath.startsWith(PUBLIC_DIR)) return json(res, 403, { error: "Forbidden" });
  try {
    const content = await readFile(filePath);
    const mime = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".svg": "image/svg+xml",
    }[extname(filePath)] || "application/octet-stream";
    res.writeHead(200, { "content-type": mime, "cache-control": "no-store" });
    res.end(content);
  } catch (error) {
    if (error.code === "ENOENT") return json(res, 404, { error: "Not found" });
    throw error;
  }
}

export function createAppServer() {
  return createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
    try {
      if (url.pathname === "/oauth/callback") return await handleCallback(res, url);
      if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
      return await serveStatic(res, url.pathname);
    } catch (error) {
      console.error(error);
      return json(res, error.status || 500, {
        error: error.message || "Internal server error",
        details: error.details || undefined,
      });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createAppServer().listen(PORT, "127.0.0.1", () => {
    console.log(`Reddit access check running at http://127.0.0.1:${PORT}`);
  });
}
