import test from "node:test";
import assert from "node:assert/strict";
import { createAppServer } from "../server.js";

async function withServer(run) {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("serves the app and public status without secrets", async () => {
  await withServer(async (base) => {
    const page = await fetch(base);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Reddit Access Check/);

    const status = await (await fetch(`${base}/api/status`)).json();
    assert.equal("clientSecret" in status, false);
    assert.deepEqual(status.scopes, ["identity", "read", "mysubreddits"]);
  });
});

test("rejects invalid subreddit names before making an API request", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/test/subreddit?name=bad/name`);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /valid subreddit/i);
  });
});

test("requires a descriptive Reddit user agent", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "client",
        clientSecret: "secret",
        redirectUri: "http://127.0.0.1:3000/oauth/callback",
        userAgent: "generic-agent",
      }),
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /User-Agent/);
  });
});

test("builds an authorization-code URL with the required read-only scopes", async () => {
  await withServer(async (base) => {
    const configResponse = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "client-id",
        clientSecret: "secret",
        redirectUri: "http://127.0.0.1:3000/oauth/callback",
        userAgent: "desktop:access-check:v0.1.0 (by /u/tester)",
      }),
    });
    assert.equal(configResponse.status, 200);

    const startResponse = await fetch(`${base}/api/oauth/start`);
    assert.equal(startResponse.status, 200);
    const { authorizeUrl } = await startResponse.json();
    const authorization = new URL(authorizeUrl);
    assert.equal(authorization.origin, "https://www.reddit.com");
    assert.equal(authorization.pathname, "/api/v1/authorize");
    assert.equal(authorization.searchParams.get("response_type"), "code");
    assert.equal(authorization.searchParams.get("duration"), "permanent");
    assert.equal(authorization.searchParams.get("scope"), "identity read mysubreddits");
    assert.ok(authorization.searchParams.get("state"));
  });
});
