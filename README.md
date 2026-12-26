# Krikbuzz Live

A real-time, mobile-first simulated cricket match centre with live scoring, predictions, fan chat, grounded AI commentary and Q&A, Redis-backed WebSocket fan-out, and PWA support.

## 1. Quick start

Install Node.js 24 and npm. From the extracted project folder:

    npm ci
    cp .env.example .env
    npm start

Open http://localhost:3000. The fictional six-over match loops forever, one delivery every 2.5 seconds. The demo's sequence remains monotonic across innings, rounds and restarts. Sign up to predict and chat.

### Configure actual AI

Set your own provider credential in .env (never commit it):

    LLM_API_KEY=YOUR_REAL_KEY
    LLM_BASE_URL=https://api.groq.com/openai/v1
    LLM_MODEL=llama-3.1-8b-instant

Use a model available in your provider account and check its quotas. Alternatively set GROQ_API_KEY, GEMINI_API_KEY or OPENROUTER_API_KEY and override LLM_MODEL. Restart after editing .env. Without a key the UI explicitly indicates local facts and uses deterministic commentary + local abuse filtering. Actual AI processing requires a working key.

Set ADMIN_EMAIL and ADMIN_PASSWORD (8+ chars) before first start to seed a private admin; signup always creates a fan. Set VAPID_SUBJECT to your real contact email as a mailto: URL or HTTPS contact URL. VAPID keys and the JWT secret are generated automatically and persisted if not specified. Do not put credentials in your repository.

## 2. Run the two-hub version

Recommended locally (Docker installed):

    cp .env.example .env
    # Edit .env with your LLM key and admin credentials.
    docker compose up --build

Compose supplies Redis 7 on a private network and mounts a persistent volume. The app starts two independent Node worker processes (hub-1 and hub-2) on one HTTP port; only one automatically simulates deliveries. HTTP and WebSocket upgrades are distributed using Node cluster round-robin. Redis Pub/Sub fans out committed events to both hubs. SQLite WAL is a shared **local** disk; run both worker processes on the same machine/volume. Do not scale the entire service across separate disks or machines; migrate to a shared database first.

If Redis is already running locally, set REDIS_URL=redis://localhost:6379 in .env and npm start. Without REDIS_URL, npm start intentionally runs a single hub, so Redis-backed multi-hub fan-out is disabled.

## 3. Deploy to Render

The included render.yaml declares one always-on Node web service with a persistent disk and one private managed Redis-compatible Key Value service. Render injects REDIS_URL, enabling both hubs automatically. Paid plans and the disk may incur charges; review the dashboard before creating resources. A sleeping service or ephemeral storage will not satisfy the always-live and durability requirements.

1. Push the project files to a Git repository. Do not commit .env, node_modules or data/.
2. In Render, create a Blueprint pointing at the repository. Review the services and costs.
3. Enter LLM_API_KEY, ADMIN_EMAIL, ADMIN_PASSWORD and VAPID_SUBJECT in environment prompts (subject example: mailto:your-email@example.com).
4. For another provider, set LLM_BASE_URL and LLM_MODEL accordingly. The Blueprint creates the JWT secret and connects Redis. Keep a single Render web service replica with two child processes and one local disk.
5. Deploy. Open /api/health and /api/matches/demo/snapshot. The latter reports realtime.redis=true and realtime.instance (hub-1 or hub-2).
6. Run npm run load -- https://YOUR-LIVE-URL 50 --require-two to verify both hubs and delivery latency.
7. On HTTPS, enable wicket alerts and check delivery while the tab is closed. Use a supported browser/device; iOS requires an installed web app for web push. Voice needs microphone permission and browser support.

Official deployment references: https://render.com/docs/blueprint-spec and https://render.com/docs/key-value.

Manual deployment alternative: Node web service, build npm ci --omit=dev, start npm start, attach disk at /var/data, set DB_PATH=/var/data/krikbuzz.sqlite, NODE_VERSION=24.0.0 and REDIS_URL from a private Redis service in the same region, plus the environment values above.

## 4. API contract

All requests JSON. Bearer tokens from signup/login. Public reads and ask; prediction/chat require a token; simulate requires admin. Errors use {"error":"description"}.

| Method | Path | Body / result |
|---|---|---|
| GET | /api/health | {"status":"ok"} |
| POST | /api/auth/signup | {email,password,name} → {token,user}, 201 |
| POST | /api/auth/login | {email,password} → {token,user} |
| GET | /api/matches | {matches:[...]} including demo with current score, prediction window, lastSeq |
| GET | /api/matches/demo/balls?since=0 | {balls:[...]} ascending seq, strictly greater than since |
| WS | /ws?matchId=demo&since=0 | {type:"ball",seq,...}, then ready, commentary, chat, leaderboard and summary events |
| POST | /api/matches/demo/predictions | {innings,over,bucket,round?}; 201, 409 locked/duplicate |
| GET | /api/matches/demo/leaderboard | {leaderboard:[...]} |
| POST | /api/matches/demo/chat | {text}; 201, 422 abusive, 429 rate exceeded |
| POST | /api/matches/demo/ask | {question} → {answer,source} |
| POST | /api/matches/demo/simulate | admin only; immediately generates one ball |
| GET | /api/push/public-key | {publicKey} (VAPID) |
| POST | /api/push/subscribe | browser PushSubscription JSON; persists subscription |
| POST | /api/push/unsubscribe | {endpoint}; removes subscription |

Extra reads: GET /api/matches/demo, /snapshot, /chat, and authenticated /predictions.

Over and innings identifiers are one-based. Ball notation on screen is zero-based completed overs + legal delivery position. Buckets: "0-5", "6-10", "11+" (Unicode dashes accepted). Predictions close with the first delivery (even extras); points are assigned after six legal balls or an innings-ending partial over: 10 correct, 3 adjacent, 0 distant. Optional round prevents stale predictions across infinite loops. Leaderboard aggregates rounds.

## 5. Engineering design

- Node 24, Express, ws, SQLite WAL, Redis Pub/Sub, JWT HS256, salted scrypt, Web Push/VAPID.
- Responsive vanilla HTML/CSS/JS with accessible labels, keyboard focus and status announcements; same-origin APIs and WebSockets.
- Commit ball, state & scoring transactionally. Each peer has lastSeq; Redis signals a new commit and a hub reads the ordered durable tail. 500 ms catch-up polling repairs missed pub/sub. Replay cursor is the last delivery sent, not a new database MAX(seq) that could skip a concurrent ball.
- Prediction lock, unique constraint, atomic scoring and shared rate-limit counters use SQLite transactions; switching replicas cannot bypass them.
- AI outputs constrained to factual commentary variants and computed answer choices. Unsupported questions refuse. No model-written score number. Commentary enriched asynchronously. Moderation uses local screening and model classifier (fails closed on provider outage).
- PWA service worker caches shell; browser keeps latest scorecard for offline use. Real Web Push uses PushManager, stored subscriptions, auto-generated VAPID keys, encrypted server push on wickets, service worker push handler and click-through. Permission required. Voice uses SpeechRecognition where supported.
- Provider failure and push cannot block the simulator.

## 6. Test

    npm test
    # With a reachable Redis:
    REDIS_TEST_URL=redis://localhost:6379 npm test
    npm run load -- http://localhost:3000 50 --require-two

Without REDIS_TEST_URL the real Redis integration test is skipped, not reported as passed. Local verification includes 12 tests with a real Redis instance, two-process 50-client load check, and Chromium desktop/mobile & offline smoke tests. The public URL, real LLM key, external Web Push delivery and microphone still require deployment/device checks.

## Scope

Two process-level WebSocket hub instances share a host and SQLite WAL, suitable for a single-host deployment, not a multi-host deployment. Use shared PostgreSQL and an outbox/Redis Streams for independent machines. Push is best-effort (browser OS, permission, network, provider), bounded concurrent sends and expired subscription cleanup. Six-over cricket is simplified, not a real match. No betting.

Optional browser/accessibility regression suite:

    npx playwright-core install chromium
    npm run test:ui

If Chromium is already installed, set CHROME_PATH to the executable instead. This runs the app with a fresh in-memory database, checks interactive features, offline reload, desktop/mobile width and axe WCAG A/AA rules. It does not require a real LLM key.
