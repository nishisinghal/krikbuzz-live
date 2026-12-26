# Krikbuzz Live — Architecture

Krikbuzz Live is a mobile-first, real-time match centre for a continuously simulated cricket match. It combines live scoring, predictions, fan chat, grounded AI features and PWA functionality in a single web application.

## 1. System overview

```mermaid
flowchart TD
    B["Browser / PWA"] <-->|"HTTPS REST + WSS"| C["Node.js cluster listener"]
    C <--> H1["Hub 1: Express + WebSocket"]
    C <--> H2["Hub 2: Express + WebSocket"]
    SIM["Ball simulator (hub 1 only)"] --> H1
    H1 <-->|"Transactions and event replay"| DB[("Shared SQLite database · WAL")]
    H2 <-->|"Transactions and event replay"| DB
    H1 <-->|"Publish / subscribe"| R[("Redis Pub/Sub")]
    H2 <-->|"Publish / subscribe"| R
    H1 <-->|"AI enrichment / moderation / Q&A"| AI["LLM provider"]
    H2 <-->|"Moderation / Q&A"| AI
    H1 --> P["Web Push service"]
    H2 --> P
    P --> SW["Service worker"]
    SW --> B
```

The web client and API are served from the same origin. Node.js cluster distributes HTTP requests and WebSocket connections across two independent worker processes when Redis is configured. Both workers run on the same host and access the same SQLite database. Only hub 1 automatically advances the simulated match; the administrator endpoint can trigger an additional delivery on either worker.

### Technology stack

| Layer | Technology |
|---|---|
| Frontend | HTML, CSS, vanilla JavaScript |
| Backend | Node.js, Express |
| Real-time communication | Native WebSocket using ws |
| Persistent database | SQLite with write-ahead logging (WAL) |
| Cross-hub communication | Redis Pub/Sub |
| Authentication | JWT (HS256), salted scrypt password hashing |
| AI | Configurable OpenAI-compatible LLM API (Groq, Gemini or OpenRouter) |
| Background notifications | Web Push, VAPID, browser service worker |
| Offline experience | Service worker cache and browser local storage |
| Deployment | Docker Compose / Render |
| Testing | Node test runner, Playwright, axe-core |

## 2. Source code organization

| Module | Responsibility |
|---|---|
| src/start.js | Process cluster, shared listener, worker restart, single simulator ownership |
| src/server.js | REST API, authentication, WebSocket connections, simulator, transactions and fan-out |
| src/game.js | Cricket rules, scoreboard, delivery generation and prediction scoring |
| src/db.js | SQLite schema, indexes and transaction helpers |
| src/realtime.js | Redis publisher/subscriber and source-aware event forwarding |
| src/ai.js | Grounded commentary, match Q&A, moderation and innings highlights |
| src/push.js | VAPID keys, subscription validation and asynchronous wicket notifications |
| public/app.js | Client state, live updates, reconnection, predictions, chat, voice and push subscription |
| public/sw.js | Offline app shell, background push notifications and notification clicks |
| test/ | Unit, contract, Redis and push integration tests |
| test-load.mjs | Multi-client WebSocket latency and hub distribution verification |
| test-ui.mjs | Browser interaction, offline and accessibility tests |

## 3. Match simulation and real-time delivery

The demo uses the match ID "demo". A delivery is generated approximately every 2.5 seconds by default. The simulator maintains a six-over match with two innings and automatically starts a new round after completion. Runs, wickets, legal deliveries, extras, overs and run rate are calculated in application code.

```mermaid
sequenceDiagram
    participant S as Simulator (hub 1)
    participant D as SQLite
    participant H as Hub 1
    participant R as Redis
    participant J as Hub 2
    participant U as Connected clients
    S->>D: BEGIN IMMEDIATE
    S->>D: Update match state, insert ball, settle predictions
    D-->>S: Commit with increasing seq
    S->>H: Broadcast committed event
    H->>D: Read ordered unseen deliveries
    H-->>U: Send ball to local clients
    H->>R: Publish event
    R-->>J: Forward event
    J->>D: Read ordered unseen deliveries
    J-->>U: Send ball to other clients
    Note over S,U: AI commentary and wicket push run asynchronously after commit.
```

The ball and updated match state are committed atomically before any notification. Each delivery receives a monotonically increasing database sequence number. Illegal deliveries still receive sequence numbers but do not increase the count of legal balls.

Redis provides low-latency signaling, not the authoritative event store. Hubs read committed rows from SQLite in ascending sequence order; the publisher ignores its own Redis message to avoid duplicate handling. A 500 ms catch-up interval recovers missed Redis ball notifications. A 30-second heartbeat detects disconnected sockets, and slow consumers are disconnected so they can reconnect and replay.

## 4. Reconnection and consistency

The client tracks the last applied sequence number, lastSeq. After a connection breaks it reconnects using:

```text
/ws?matchId=demo&since=LAST_SEQ
```

The server reads events strictly greater than that sequence, sends them in ascending order, and then continues the live stream. Each WebSocket connection maintains its own cursor. The ready event reports the last sequence actually sent, avoiding a race with concurrently committed deliveries.

The browser ignores duplicate deliveries and reconnects when it detects a gap. The REST endpoint /api/matches/demo/balls?since=LAST_SEQ also exposes the durable replay history. As long as the database is preserved, a worker restart does not reset the match sequence.

## 5. Data model

| Table | Purpose |
|---|---|
| users | Identity, unique email, password hash and fan/admin role |
| state | Current simulator state and persistent application keys |
| balls | Ordered delivery log and embedded score snapshots; seq is the primary key |
| predictions | Per-fan predictions, innings/round/over, bucket and settled points |
| chat | Match messages linked to users |
| summaries | Three grounded highlights per completed innings |
| rate_hits | Shared sliding-window rate-limit timestamps |
| subscriptions | Browser Web Push endpoints and encryption keys |

Foreign keys associate predictions and chat with users. Indexed ball sequences support ordered replay. The prediction uniqueness constraint covers match_id, round, innings, over and user_id. Transactions use BEGIN IMMEDIATE for writes to serialize prediction checks, simulation updates and scoring across both workers.

### Prediction lifecycle

1. A signed-in fan selects a runs bucket (0–5, 6–10 or 11+).
2. The server reads the current prediction window inside a write transaction.
3. The server accepts only the next open over, before its first delivery.
4. A unique constraint rejects duplicate predictions.
5. On completion of the over (or an innings-ending partial over), actual runs determine points: 10 for correct, 3 for an adjacent bucket and 0 otherwise.
6. Updated leaderboard data is broadcast to both hubs.

The round identifier separates predictions when the simulated match loops.

## 6. AI architecture and grounding

The LLM is not responsible for computing the scoreboard or inventing match statistics. All numerical facts are calculated from stored match data.

- **Commentary:** The ball is stored and broadcast immediately with an initial factual line. An asynchronous LLM request selects the most fitting server-generated commentary variant using only the delivery data. The selected line is persisted and sent as a commentary update keyed by sequence.
- **Ask the Match:** The server recognizes supported question types, computes answers from an internally generated score snapshot and restricts the model to choose the factual answer or refusal. Unsupported queries are refused. Invalid model output never becomes a new statistic.
- **Innings summary:** Three highlights are computed from the completed innings; the model selects the lead highlight and the result is persisted.
- **Chat moderation:** A local abuse filter runs first. When an LLM provider is configured, a constrained ALLOW/BLOCK classification is then applied. Abusive messages are rejected; a configured provider outage fails closed rather than allowing unmoderated messages.

Provider calls have a five-second timeout. Commentary and factual answers have deterministic fallback behavior. Without a provider key, the system explicitly uses local facts and local moderation. A working API key is required for actual LLM processing.

## 7. Security and fan chat

- Passwords are hashed using salted scrypt; verification uses timing-safe comparison.
- JWTs authenticate requests; roles are checked against the persisted user record. Public signup always creates a fan, and manual simulation requires an admin.
- Inputs are validated, SQL uses bound parameters, and user content is escaped before insertion into the page.
- Fan chat uses a shared SQLite sliding-window rate limiter: at most five attempts per ten seconds per user. Switching hubs cannot bypass the limiter.
- Accepted messages are stored before being broadcast through Redis to connected fans.
- Credentials are supplied as environment variables and must not be committed to the repository. VAPID signing keys and the generated JWT secret are persisted in the database when applicable.

The demo stores JWTs in localStorage; a production system should additionally consider secure HttpOnly cookies, CSRF protections, hardened session management, monitoring and edge rate limits.

## 8. PWA, Web Push and voice

The service worker caches the application shell. The latest scorecard is saved locally so the user can reopen the page offline and see the last known score. Live events, predictions and chat require a connection; sequence replay catches up after reconnect.

The fan can opt into wicket alerts through the Push API. A subscription endpoint and client encryption keys are stored in SQLite. On a wicket, the server asynchronously sends a signed, encrypted Web Push payload using VAPID. The service worker can display it even if the match tab is closed; clicking a notification opens or focuses the application. Expired subscriptions are removed and users can unsubscribe. Delivery depends on an HTTPS origin, permission and supported browsers/device services.

Voice questions use the browser SpeechRecognition API to convert speech into text, then use the same grounded Ask the Match endpoint. The browser must support recognition and grant microphone permission.

## 9. Deployment topology and limitations

Docker Compose provisions the web application, Redis and a persistent database volume. On Render, the application is deployed as one web service with two Node worker processes, a private Redis-compatible Key Value service and a shared local SQLite file. The application automatically enters clustered mode when REDIS_URL is provided.

The two web workers share a host, not two independent machines. SQLite WAL supports this topology, but independent hosts would require a shared database. Durable storage depends on the hosting plan: Render free web services may sleep and have an ephemeral filesystem; a restart or redeploy can reset local SQLite data, sequences, accounts and push keys. A persistent disk and always-on service are required for durable state and uninterrupted simulation.

AI availability depends on provider credentials and quotas, push delivery is best-effort, and voice functionality depends on the browser/device. These are deployment/runtime dependencies rather than guarantees.

## 10. Verification and scaling

Local testing covered authentication, role enforcement, cricket rules, prediction locking and scoring, moderation, rate limiting, persistence, reconnect replay, Redis fan-out, encrypted push payload construction and PWA behavior. The automated backend suite passed 12 tests with Redis configured.

A local load test on the development machine produced the following measured result:

| Metric | Observed value |
|---|---:|
| Concurrent WebSocket clients | 50 |
| Clients on hub 1 | 25 |
| Clients on hub 2 | 25 |
| Arrival spread | 5.96 ms |
| Worst observed local wall-clock delivery delay | 7 ms |

These are local measurements, not a commitment about public deployment latency. The live deployment should be tested separately, including real LLM requests, external push delivery, microphone input and provider quotas.

To move toward 100,000 fans, the first bottlenecks would be socket count, process memory, CPU, network bandwidth and SQLite write contention. A multi-host architecture would use a shared PostgreSQL event log, transactional outbox, elected simulator, separate WebSocket hub replicas behind a load balancer, Redis Pub/Sub or streams for event transport and a durable replay mechanism. Distributed rate limits, bounded queues, backpressure, metrics and durable push jobs would further improve resilience.
