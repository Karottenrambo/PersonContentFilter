# Reddit OAuth Access Check

A small local, read-only diagnostic app for validating Reddit Data API approval and OAuth access before building the larger Frontier Feed.

It tests:

- OAuth authorization-code flow with state validation and refresh-token support
- `identity`: the signed-in account via `GET /api/v1/me`
- `mysubreddits`: subscribed communities via `GET /subreddits/mine/subscriber`
- `read`: account feed and a selected community feed
- Response time and Reddit rate-limit headers

Credentials and tokens are held only in the Node process. They are never sent to the browser after entry, logged, or written to disk. Restarting the app clears them.

## Prerequisites

- Node.js 20 or newer
- Approved Reddit Data API access and a registered OAuth client

Reddit currently requires OAuth, approved access, and a truthful, identifiable User-Agent. This app deliberately has no scraping fallback.

## Reddit client setup

1. Register a Reddit OAuth app as a **web app**.
2. Set its redirect URI to exactly `http://127.0.0.1:3000/oauth/callback`.
3. Use a descriptive User-Agent such as `desktop:frontier-feed-access-check:v0.1.0 (by /u/your_username)`.
4. Keep the client ID and client secret ready. Do not commit them.

If Reddit has not enabled Data API access for the client, the tester may complete only part of the OAuth flow or return `401`/`403`. Those failures are diagnostic results rather than app failures.

## Run

```bash
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000), enter the client credentials, connect Reddit, and run the probes.

Alternatively, copy `.env.example` values into your shell environment before starting. The app does not load `.env` automatically because it has no runtime dependencies.

## Test

```bash
npm test
```

## Security notes

- Bind address is loopback-only (`127.0.0.1`).
- Requested scopes are read-only: `identity`, `read`, and `mysubreddits`.
- OAuth state expires after ten minutes and is compared in constant time.
- Access and refresh tokens are never returned by `/api/status`.
- The app does not fetch linked articles, retain Reddit content, train a model, vote, post, or modify the account.

## Official references

- [Reddit Data API Wiki](https://support.reddithelp.com/hc/en-us/articles/16160319875092-Reddit-Data-API-Wiki)
- [Developer Platform & Accessing Reddit Data](https://support.reddithelp.com/hc/en-us/articles/14945211791892-Developer-Platform-Accessing-Reddit-Data)
- [Reddit OAuth2 documentation](https://github.com/reddit-archive/reddit/wiki/OAuth2)
- [Reddit API endpoint documentation](https://www.reddit.com/dev/api/)
