# Krikbuzz Live — Architecture Documentation

> Technical architecture reference for **Krikbuzz Live**, verified directly against the repository source code. Every model field, index, endpoint, middleware, environment variable name, and script listed below reflects the actual implementation. Where behavior cannot be verified from code or local tests (such as live third-party cloud behavior), it is explicitly marked **Unverified**.

---

## Table of Contents

1. [Project Overview](#1-project-overview)
2. [High-Level System Architecture](#2-high-level-system-architecture)
3. [Application Request Flow](#3-application-request-flow)
4. [Real-Time Cricket Architecture](#4-real-time-cricket-architecture)
5. [Database Design and Data Models](#5-database-design-and-data-models)
6. [AI Architecture](#6-ai-architecture)
7. [Authentication and Security](#7-authentication-and-security)
8. [API Documentation](#8-api-documentation)
9. [WebSocket Architecture](#9-websocket-architecture)
10. [Deployment Architecture](#10-deployment-architecture)
11. [Technical Trade-offs and Design Decisions](#11-technical-trade-offs-and-design-decisions)
12. [Known Limitations and Future Improvements](#12-known-limitations-and-future-improvements)
13. [Local Development Setup](#13-local-development-setup)

---

## 1. Project Overview

**Krikbuzz Live** is a full-stack, real-time cricket match centre featuring an automated ball-by-ball simulator (including a mandatory always-live looping `demo` match), WebSocket fan-out with gap-free sequence replay, over-run predictions with a live leaderboard, moderated fan chat, browser wicket push notifications, offline scorecard PWA support, voice-assisted Q&A, and Gemini-powered AI features with deterministic fallbacks.

### Main Objectives

- Deliver accurate, integer-verified cricket scoring (runs, wickets, legal balls, overs, run rates, extras) persisted before broadcast.
- Push live deliveries to all match subscribers over native WebSockets with monotonic sequence numbers (`seq`) and gap-free reconnection replay (`since`).
- Provide safe, grounded AI features (ball commentary, Ask the Match, innings summaries, chat moderation, and multilingual voice transcription) that **never block** the live scoring feed and **never invent** match stats when AI is unavailable.
- Enforce server-side JWT authentication, role-based access control (`fan` vs `admin`), and rate limiting on authentication and chat endpoints.

### Core Features

| Area | Implemented Behavior |
|---|---|
| **Auth & Roles** | Signup (always `fan`), login (`bcrypt` 12 rounds + 7-day JWT), `/api/auth/me`, server-enforced `admin` middleware, login/signup rate limiting. |
| **Live Feed & Scoring** | Always-live `demo` match (`3s` cadence, loops indefinitely preserving monotonic `seq`), scheduled auto-start for upcoming matches, admin simulator control (`start`, `pause`, `resume`, `stop`, `reset`). |
| **Realtime Fan-out** | Native `ws` server at `/ws?matchId=<id>&since=<seq>`, gap-free replay buffer, strict sequence deduplication, optional Redis Pub/Sub cross-instance broadcasting. |
| **Predictions & Leaderboard** | Predict next-over run bucket (`0-5`, `6-10`, `11+`), server-side locking when the over begins, cycle-aware uniqueness, idempotent settlement (`10` exact / `3` adjacent / `0` miss), live aggregated leaderboard. |
| **Fan Chat & Moderation** | Per-match real-time chat, `5` messages / `10s` sliding-window limit (`HTTP 429`), hybrid local + Gemini moderation (`HTTP 422` on abuse, never persisted or broadcast). |
| **AI & Grounding** | Centralized Gemini service with quota-aware circuit breaker, immediate fact-only fallback commentary + over-wise Gemini batch upgrade, Ask the Match (cross-match MongoDB lookups, EN/HI/Hinglish), cycle-scoped innings summaries (exact 3 highlights), voice STT (`gemini-audio` with browser fallback). |
| **PWA & Push** | Web App Manifest, Service Worker (`frontend/public/sw.js`) for shell/static/public-match caching and Web Push wicket alerts (`web-push` + VAPID), bounded `localStorage` offline scorecard cache (`scorecardCache.js`). |

### Technology Stack

| Layer | Technology | Source Evidence |
|---|---|---|
| **Frontend UI** | React `18.3.1`, React Router `6.28.2`, Tailwind CSS `3.4.17` | `frontend/package.json` |
| **Build Tool** | Vite `6.0.7` | `frontend/package.json` |
| **HTTP Client** | Axios `1.7.9` | `frontend/src/services/api.js` |
| **Backend Runtime** | Node.js, Express `4.21.2` | `backend/package.json` |
| **Database** | MongoDB + Mongoose `8.9.5` | `backend/src/config/db.js` |
| **Realtime** | Native `ws` `8.18.0` | `backend/src/websocket/websocketServer.js` |
| **Scaling Pub/Sub** | `redis` `6.4.0` (optional; enabled when `REDIS_URL` is set) | `backend/src/websocket/redisPubSub.js` |
| **AI Provider** | Google Gemini via `@google/genai` `1.0.0` (default model `gemini-2.5-flash`) | `backend/src/services/geminiService.js` |
| **Auth / Crypto** | `bcrypt` `5.1.1`, `jsonwebtoken` `9.0.2` | `backend/src/services/authService.js` |
| **Web Push** | `web-push` `4.0.0` (optional; enabled when VAPID keys are set) | `backend/src/services/pushNotificationService.js` |
| **Hosting** | Vercel (frontend + `/api/:path*` rewrite), Railway (backend API + WS + optional Redis) | `frontend/vercel.json` |

### Frontend vs Backend Responsibilities

- **Frontend (`frontend/src/`)**: Renders Stitch-based responsive UI, routes via `react-router-dom` (`App.jsx`), manages auth session (`AuthContext.jsx`) with offline JWT preservation, polls lightweight match summaries (`MatchContext.jsx`), connects to `/ws` with reconnection and batch sequence sync (`useMatchWebSocket.js`), caches bounded offline scorecards (`scorecardCache.js`), registers Service Worker & Web Push (`pushService.js`), and handles dual-engine voice input/TTS (`useVoiceAssistant.js`).
- **Backend (`backend/src/`)**: Owns all source-of-truth state in MongoDB, enforces auth/RBAC/rate limits/security headers/CORS, runs ball simulation (`simulatorService.js`) and scheduled match startup (`schedulerService.js`), calculates cricket scoring (`scoringService.js`), settles predictions (`predictionService.js`), moderates chat (`moderationService.js`), executes grounded AI & fallback workflows (`geminiService.js`, `commentaryService.js`, `askMatchService.js`, `summaryService.js`, `transcriptionService.js`), sends Web Push wicket alerts (`pushNotificationService.js`), and manages WebSocket replay and Redis Pub/Sub fan-out.

---

## 2. High-Level System Architecture

Only actually implemented integrations are shown. **No other AI provider (e.g., OpenAI, Groq, Anthropic) is implemented** — Gemini (`@google/genai`) is the sole external AI provider, paired with deterministic backend logic and template fallbacks.

```mermaid
flowchart TB
  subgraph Client["User Browser"]
    React["React 18 + Vite SPA"]
    SW["Service Worker (sw.js)"]
    Cache["localStorage (JWT + Scorecard Cache)"]
    React --- SW
    React --- Cache
  end

  subgraph Edge["Vercel Hosting"]
    VercelStatic["Static SPA Assets"]
    VercelRewrite["Rewrite: /api/:path*"]
  end

  subgraph BackendHost["Railway Hosting"]
    Express["Express API (app.js)"]
    WSS["Native WebSocket Server (/ws)"]
    Sim["Simulator + Scheduler Services"]
    SubHub["MatchSubscriptions Hub"]
    Express --> SubHub
    Sim --> SubHub
    SubHub --> WSS
  end

  subgraph Data["Data & External Services"]
    Mongo["MongoDB Atlas (Mongoose)"]
    Redis["Redis Pub/Sub (Optional)"]
    Gemini["Google Gemini API (@google/genai)"]
    PushSvc["Browser Push Services (VAPID)"]
  end

  React -->|"HTML / JS / CSS"| VercelStatic
  React -->|"HTTPS /api/* (Axios)"| VercelRewrite
  VercelRewrite -->|"Proxied HTTP /api/*"| Express
  React <-->|"WSS /ws?matchId=...&since=..."| WSS

  Express --> Mongo
  Sim --> Mongo
  WSS -->|"Replay Queries"| Mongo
  SubHub <-->|"pSubscribe / publish"| Redis
  Express -->|"Commentary / Ask / Summary / Mod / STT"| Gemini
  Sim -->|"Async Commentary / Summary"| Gemini
  Sim -->|"Wicket Alerts (web-push)"| PushSvc
  PushSvc -->|"Push Event"| SW
```

### How Data Moves

1. **Static & HTTP API traffic**: The browser loads the SPA from Vercel. Relative `/api/*` requests made by Axios are rewritten by `frontend/vercel.json` to the Railway backend before falling back to `/index.html` (or sent directly to `VITE_API_BASE_URL` if configured).
2. **Real-time streaming**: Because Vercel rewrites do not proxy WebSocket upgrades, the browser connects directly over `wss://` to the Railway host (`VITE_WS_BASE_URL`) at `/ws?matchId=<id>&since=<seq>`.
3. **Persistence & fan-out**: Every delivery, chat message, prediction, commentary, innings summary, and push notification deduplication log is written to MongoDB first, then broadcast through `matchSubscriptions` to local WebSocket sockets and (when `REDIS_URL` is configured) published to Redis Pub/Sub for sibling backend instances.
4. **AI & fallback**: Services call `geminiService.js` only when `gemini.isConfigured() && gemini.isAvailable()` is true (circuit closed). If Gemini is unconfigured, times out, returns HTTP `429` / `401` / `403`, or fails validation, deterministic calculations or template fallbacks respond immediately without blocking live feeds.

---

## 3. Application Request Flow

The standard authenticated REST lifecycle follows a layered pattern:

`React Component` → `frontend/src/services/*` → `Axios instance (api.js)` → `Express Router` → `Middleware` → `Service Layer` → `Mongoose Model` → `MongoDB` → `JSON Response` → `React State Update`

*(Note: Routes are thin Express handlers in `backend/src/routes/*.js` that delegate business logic to `backend/src/services/*.js`; there is no separate `controllers/` directory.)*

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant UI as "React Page (e.g., Predictions.jsx)"
  participant SvcFE as "predictionService.js / api.js"
  participant Express as "Express Route (matchRoutes.js)"
  participant MW as "Middleware (authenticate)"
  participant SvcBE as "Service (predictionService.js)"
  participant DB as "MongoDB (Prediction / Match)"

  User->>UI: "Select bucket (6-10) & Submit"
  UI->>SvcFE: "submitPrediction(matchId, payload)"
  SvcFE->>Express: "POST /api/matches/:id/predictions (Bearer JWT)"
  Express->>MW: "Verify JWT & load User"
  MW-->>Express: "Attach req.user"
  Express->>SvcBE: "submitPrediction({ matchId, userId, innings, over, bucket })"
  SvcBE->>DB: "Validate match/over window & insert Prediction"
  DB-->>SvcBE: "Saved Prediction document"
  SvcBE-->>Express: "Prediction JSON"
  Express-->>SvcFE: "HTTP 201 { prediction }"
  SvcFE-->>UI: "Update UI state & confirmation"
```

### Error & Timeout Handling

- `frontend/src/services/api.js` enforces a global `10000 ms` Axios timeout (overridden to `15000 ms` for `askMatchQuestion` and `regenerateInningsSummary`, and `20000 ms` for `transcribeAudio`).
- Response interceptor normalizes server errors (`error.response?.data?.error`) into enriched `Error` objects carrying `.status`, `.data`, and `.code`.
- `backend/src/middleware/errorHandler.js` converts thrown `HttpError` instances and Mongoose validation/cast/duplicate errors into consistent JSON `{ error }` responses.

---

## 4. Real-Time Cricket Architecture

### Live Ball Lifecycle

1. **Event generation**: `simulatorService.js` runs at most **one** interval per `matchId`, synchronized by a per-match asynchronous mutex (`withOpLock`) across `start()`, `pause()`, `stop()`, `reset()`, and auto-reset callbacks. For `demo`, `DEMO_INTERVAL_MS = 3000` ms is enforced and `ensureDemoRunning()` self-heals via `server.js` startup and `schedulerService.js` (`5000 ms` poll).
2. **Scoring & persistence**: `scoringService.recordDelivery()` enforces innings limits (`maxOvers * 6` legal balls, `10` wickets, target chase completion in Innings 2), assigns the next strictly increasing `seq`, persists the `Ball` document, and updates the `Match` snapshot (`score`, `wickets`, `legalBalls`, `battingStats`, `bowlingStats`, `fallOfWickets`, `currentPlayers`, `lastSeq`).
3. **WebSocket broadcast & Redis fan-out**: Immediately after persistence, `simulatorService` broadcasts the `ball` and `match_state` events via `matchSubscriptions.broadcast(matchId, event)`. Local subscribers receive the event synchronously; if `RedisPubSub` is ready, the event is published to `<prefix>:match:<matchId>` tagged with `originId` so remote instances deliver it to their clients without echoing back to the sender.
4. **Non-blocking side effects**:
   - `lockPredictionsForOver` / `settleOver` lock upcoming overs and settle completed overs idempotently (`leaderboard_updated` event).
   - `generateCommentaryAsync` executes on `setImmediate` — writes immediate factual fallback commentary (`source: 'fallback'`) and broadcasts it; if an over just completed and Gemini is available, runs one batched over-wise AI upgrade (`generateOverCommentaryBatch`).
   - `getOrGenerateInningsSummary(..., { ifNotExists: true })` runs when an innings ends and emits `summary_ready`.
   - `sendWicketNotificationAsync` dispatches Web Push notifications on genuine wickets only, deduplicated via `WicketNotificationLog` unique `(matchId, seq)`.
5. **Active-cycle filtering & pagination**:
   - `demo` archives completed cycles into `match.completedCycles` (capped at `MAX_STORED_CYCLES = 20`) and increments `currentCycle` while keeping `seq` strictly monotonic forever.
   - `GET /api/matches/:id/balls` and `GET /api/matches/:id/commentaries` default an omitted `since` parameter to `completedCycles.at(-1)?.endSeq ?? 0`.
   - `LiveMatch.jsx` pre-seeds UI from `scorecardCache` or `MatchContext`, fires `fetchMatch`, `fetchBalls(matchId, undefined, 300)`, and `fetchCommentaries(matchId, { limit: 300 })` in parallel, and paginates up to `2` extra pages (`500` items each, max `1,300` active-cycle deliveries) for long 50-over ODIs.
6. **Frontend WebSocket cursor & deduplication**:
   - `LiveMatch.jsx` waits for `fullMatchLoaded` (so `completedCycles` is known) before opening WS, passing `initialSince = activeCycleStartSeq` so a fresh visitor never triggers `since=0` replay of thousands of old cycle balls.
   - `useMatchWebSocket.js` tracks `lastSeqRef` and `seenSeqsRef`, syncs REST balls in a single batch via `registerSeqs(seqs)`, and reconnects with exponential backoff (`min(8000, 1000 * 1.5^attempt)` ms) sending `since=lastSeqRef.current`.

```mermaid
sequenceDiagram
  autonumber
  participant Sim as "SimulatorService (Instance A)"
  participant Score as "ScoringService"
  participant DB as "MongoDB"
  participant SubA as "MatchSubscriptions (A)"
  participant Redis as "Redis Pub/Sub"
  participant SubB as "MatchSubscriptions (B)"
  participant Client as "Browser (LiveMatch.jsx)"
  participant Async as "Async Side Effects"

  Sim->>Score: "recordDelivery(matchId, delivery)"
  Score->>DB: "Persist Ball (seq = N) & update Match snapshot"
  DB-->>Score: "Persisted Ball + updated Match"
  Score-->>Sim: "{ ballEvent, matchSnapshot, completedOver, inningsCompleted }"
  Sim->>SubA: "broadcast(matchId, ballEvent)"
  SubA->>Client: "WS send (local clients on A)"
  SubA->>Redis: "PUBLISH <prefix>:match:<matchId> (originId = A)"
  Redis-->>SubB: "pSubscribe message (originId != B)"
  SubB->>Client: "WS send (remote clients on B)"
  Sim-->>Async: "setImmediate: commentary, summary, wicket push, prediction settle"
  Async->>DB: "Save Commentary / Summary / WicketNotificationLog / Prediction"
  Async->>SubA: "broadcast commentary / summary_ready / leaderboard_updated"
  Note over Client: "Dedupes by seq via seenSeqsRef; updates scoreboard & feed"
```

---

## 5. Database Design and Data Models

All 10 Mongoose models live in `backend/src/models/`. String `_id` is used on `Match` (so IDs like `"demo"` are exact); all other models use default MongoDB `ObjectId` `_id`.

```mermaid
erDiagram
  USER ||--o{ PREDICTION : "submits"
  USER ||--o{ CHAT : "posts"
  USER ||--o{ ASSISTANT_MESSAGE : "asks"
  USER ||--o{ PUSH_SUBSCRIPTION : "owns"
  MATCH ||--o{ BALL : "records"
  MATCH ||--o{ COMMENTARY : "describes"
  MATCH ||--o{ PREDICTION : "has"
  MATCH ||--o{ CHAT : "hosts"
  MATCH ||--o{ INNINGS_SUMMARY : "summarizes"
  MATCH ||--o{ WICKET_NOTIFICATION_LOG : "dedupes"

  USER {
    ObjectId _id PK
    string name
    string email UK
    string passwordHash
    string role
    Date createdAt
  }
  MATCH {
    string _id PK
    string name
    string format
    string venue
    string status
    number currentCycle
    number currentInnings
    string battingTeam
    number score
    number wickets
    number legalBalls
    number target
    number lastSeq
    string simulatorStatus
    boolean autoStart
    boolean autoResetOnComplete
    Date scheduledAt
  }
  BALL {
    ObjectId _id PK
    string matchId FK
    number cycle
    number seq
    number innings
    number over
    number ballInOver
    string batsman
    string bowler
    number runsOffBat
    number totalRuns
    boolean isLegal
    number scoreAfter
    number wicketsAfter
    number legalBallsAfter
  }
  COMMENTARY {
    ObjectId _id PK
    string matchId FK
    number seq
    string text
    string status
    string source
  }
  PREDICTION {
    ObjectId _id PK
    string matchId FK
    ObjectId userId FK
    number cycle
    number innings
    number over
    string bucket
    number actualRuns
    string actualBucket
    number points
    string status
    Date settledAt
  }
  CHAT {
    ObjectId _id PK
    string matchId FK
    ObjectId userId FK
    string userName
    string text
    string moderationStatus
  }
  ASSISTANT_MESSAGE {
    ObjectId _id PK
    ObjectId userId FK
    string conversationKey
    string role
    string text
    string intent
    array resolvedMatchIds
    string language
  }
  INNINGS_SUMMARY {
    ObjectId _id PK
    string matchId FK
    number cycle
    number innings
    string summary
    array highlights
    string source
  }
  PUSH_SUBSCRIPTION {
    ObjectId _id PK
    ObjectId userId FK
    string endpoint UK
    object keys
  }
  WICKET_NOTIFICATION_LOG {
    ObjectId _id PK
    string matchId FK
    number cycle
    number seq
    string status
    number sentCount
    number failedCount
    number expiredRemoved
    Date completedAt
  }
```

### Detailed Schema Summary

| Model | File | Key Fields & Constraints | Indexes (Verified) |
|---|---|---|---|
| `User` | `models/User.js` | `name` (1–80), `email` (lowercase, max 160), `passwordHash`, `role` (`fan` \| `admin`, default `fan`). JSON transform strips `passwordHash` and `__v`. | `{ email: 1 }` **unique** |
| `Match` | `models/Match.js` | String `_id`; `name`, `format` (`T20I` \| `ODI` \| `Test` \| `T20`), `venue`, `scheduledAt`, `autoStart`, `autoResetOnComplete`, `currentCycle` (int ≥ 1), `completedCycles[]`, `maxOvers` (1–50), `teamA`/`teamB` (`name`, `shortName`, `score`, `wickets` 0–10, integer `legalBalls`), `status` (`upcoming` \| `live` \| `completed`), `currentInnings` (1–2), `battingTeam`, `score`, `wickets`, `legalBalls`, `target`, `resultText`, `lastSeq`, `simulatorStatus` (`stopped` \| `running` \| `paused`), `simulatorIntervalMs` (500–3000), `lastBallAt`, `roster`, `currentPlayers`, `battingStats[]`, `bowlingStats[]`, `fallOfWickets[]`. | `{ status: 1, scheduledAt: -1 }` |
| `Ball` | `models/Ball.js` | `matchId` (ref `Match`), `cycle` (int ≥ 1), `seq` (int ≥ 1), `innings` (1–2), `over` (int ≥ 0), `ballInOver` (≥ 1), `batsman`, `bowler`, `runsOffBat`, `extras` (`wide`, `noBall`, `bye`, `legBye`, `penalty`, `total`), `totalRuns`, `isLegal`, `wicket` (`isWicket`, `kind`, `playerOut`), `displayLabel`, `overText`, `scoreAfter`, `wicketsAfter`, `legalBallsAfter`, `description`. `createdAt` only. | `{ matchId: 1 }` (field index), `{ matchId: 1, seq: 1 }` **unique**, `{ matchId: 1, innings: 1, over: 1, seq: 1 }` |
| `Commentary` | `models/Commentary.js` | `matchId` (ref `Match`), `seq` (≥ 1), `text`, `status` (`pending` \| `completed` \| `failed`), `source` (`gemini` \| `fallback`). | `{ matchId: 1, seq: 1 }` **unique** |
| `Prediction` | `models/Prediction.js` | `matchId`, `cycle`, `userId` (ref `User`), `innings` (1–2), `over` (int ≥ 0), `bucket` (`0-5` \| `6-10` \| `11+`), `actualRuns`, `actualBucket`, `points` (`0` \| `3` \| `10`), `status` (`open` \| `locked` \| `settled`), `settledAt`. | `{ matchId: 1, userId: 1, cycle: 1, innings: 1, over: 1 }` **unique**, `{ matchId: 1, status: 1, points: -1 }`, `{ matchId: 1, innings: 1, over: 1, status: 1 }`, `{ userId: 1, matchId: 1 }` |
| `Chat` | `models/Chat.js` | `matchId`, `userId`, `userName`, `text` (1–200 chars), `moderationStatus` (enum `['approved']` — rejected messages are never stored). | `{ matchId: 1, createdAt: -1 }`, `{ matchId: 1, userId: 1, createdAt: -1 }` |
| `AssistantMessage` | `models/AssistantMessage.js` | `userId`, `conversationKey` (default `'global'`), `role` (`user` \| `assistant`), `text` (max 2000), `intent`, `resolvedMatchIds[]`, `language` (`english` \| `hindi` \| `hinglish`). | `{ userId: 1, conversationKey: 1, createdAt: 1 }` |
| `InningsSummary` | `models/InningsSummary.js` | `matchId`, `cycle`, `innings` (1–2), `summary`, `highlights[]` (**validated exact length `3`**: `label`, `title`, `text`, `seq`), `source` (`gemini` \| `computed`). | `{ matchId: 1, cycle: 1, innings: 1 }` **unique** |
| `PushSubscription` | `models/PushSubscription.js` | `userId` (ref `User`, indexed), `endpoint`, `keys` (`p256dh`, `auth`). JSON transform strips `keys` and `__v`. | `{ endpoint: 1 }` **unique**, `{ userId: 1 }` |
| `WicketNotificationLog` | `models/WicketNotificationLog.js` | `matchId`, `cycle`, `seq`, `status` (`sending` \| `completed` \| `failed`), `sentCount`, `failedCount`, `expiredRemoved`, `completedAt`. | `{ matchId: 1, seq: 1 }` **unique** |

---

## 6. AI Architecture

### Centralized Provider & Quota-Aware Circuit Breaker (`backend/src/services/geminiService.js`)

All AI calls across the backend go through `geminiService.js`, which instantiates `@google/genai` lazily on the server only (the key is never sent to or referenced by `frontend/`).

- **Configuration check (`isConfigured()`)**: Returns `false` if `GEMINI_API_KEY` is missing, starts with `replace_with_`, or length ≤ 10.
- **Availability check (`isAvailable()`)**: Calls `Boolean(module.exports.isConfigured()) && !isTemporarilyRateLimited()`.
- **Error classification & cooldowns (`classifyGeminiError` + `recordFailure`)**:
  - `DAILY_QUOTA` (`429` + `PerDay` / `GenerateRequestsPerDay` / daily message): opens circuit for **30 minutes**.
  - `RATE_LIMIT` (per-minute `429` / `RESOURCE_EXHAUSTED`): opens circuit for **60 seconds**.
  - `INVALID_KEY` (`401` / `403` / invalid key message): opens circuit for **1 hour** (or auto-resets if key/model changes).
  - Transient errors (`TIMEOUT`, `NETWORK`, `TRANSIENT_HTTP` `500`/`502`/`503`/`504`): max `1` backoff retry on `generateText`, and opens circuit for **45 seconds** after **3 consecutive failures**.
  - When the cooldown elapses, the circuit transitions to closed on the next check (half-open recovery attempt).

### Feature-by-Feature Breakdown (Gemini vs Deterministic vs Fallback)

| Feature | File | Gemini-Generated (When Available) | Deterministic Calculation / Validation | Fallback When Gemini Is Unavailable |
|---|---|---|---|---|
| **Ball Commentary** | `commentaryService.js` | Optional over-wise **batched** upgrade (`generateOverCommentaryBatch`, 1 call per completed over) returning JSON keyed by `seq`. | `validateCommentaryLine()` rejects empty lines, bowling-team score swaps, mismatched `X/Y` scores, and fake/missed wickets. | **Immediate** varied fact-only template per ball (`source: 'fallback'`), derived strictly from `Ball` data. Always runs first so live scoring never waits. |
| **Ask the Match** | `askMatchService.js` | Natural phrasing (EN/HI/Hinglish) grounded strictly on verified MongoDB JSON payload + recent `AssistantMessage` history. | Dedicated lookups: `buildVerifiedContext()` (active-cycle filtered), `buildHistoricalContext()` (`Match` stats + `completedCycles` + `Ball.aggregate()`), `batterStats`, `bowlerStats`, `topScorer`, `mostWickets`, `overRuns`, `chaseStatus`, `currentScore`, `lastBallLookup`, `hasUnknownPlayerMention`, `passesNumericGrounding()`. | Direct verified deterministic response in English, Hindi, or Hinglish (or explicit refusal if data/player is unavailable). Greetings and general rules do not query match collections. |
| **Innings Summary** | `summaryService.js` | Optional 1–2 sentence rewrite of the computed summary. | `computeFactualHighlights()` computes score, wickets, overs, run rate, best batter, best bowler, and highest-scoring over directly from persisted `Ball` docs (**always 3 highlights**). `passesNumericGrounding()` rejects invented numbers. | Computed factual summary (`source: 'computed'`). `GET /api/matches/:id/summary` is strictly read-only and never calls Gemini or writes to MongoDB. |
| **Chat Moderation** | `moderationService.js` | Tier 4 classifies ambiguous/context-dependent EN/HI/Hinglish messages (`maxRetries: 0`). | Tier 1: local abuse regexes (EN, Hindi, Hinglish, disguised spacing/punctuation, prompt injection/secret exfiltration). Tier 2: strict clean cricket/greeting allowlist. Tier 3: bounded TTL verdict cache. Logs layer/decision only (no raw abusive text). | If Gemini is unavailable, ambiguous/suspicious messages fail safely via fallback guard (`HTTP 422`); clean allowlisted banter still passes. |
| **Voice Transcription** | `transcriptionService.js` | In-memory multimodal audio transcription (`gemini-audio`, verbatim EN/HI/Hinglish cricket prompt, `4 MB` max binary). | MIME normalization, size/base64 validation, `[[SILENCE]]` marker check, `500`-char cap. Audio is never saved to disk or DB. | Returns HTTP `503` with `fallbackRecommended: true`; frontend (`useVoiceAssistant.js`) falls back to browser Web Speech API (`en-IN` / `hi-IN`). |

### Automated Test Behavior (Mocked / Disabled Gemini)

During automated tests, `GEMINI_API_KEY` is set to `'replace_with_disabled'` (so no live quota is consumed), or `gemini.isConfigured` / `gemini.generateText` are mocked in-memory to verify prompt construction, numeric grounding rejection, over-wise batching, and error fallbacks. **Mocked tests do not verify live Gemini response quality.**

---

## 7. Authentication and Security

- **Signup & Login (`authService.js`, `authRoutes.js`)**:
  - Passwords hashed with `bcrypt` (`SALT_ROUNDS = 12`).
  - Public signup **always** assigns `role: 'fan'`, ignoring any client-supplied `role`.
  - Duplicate email returns HTTP `409`; invalid login returns HTTP `401`.
  - Tokens signed with `JWT_SECRET` (`expiresIn: '7d'`, claims `{ sub, role, email }`).
  - **OTP verification is not implemented** in this codebase.
- **Authorization Middleware**:
  - `authenticate.js`: Verifies `Authorization: Bearer <token>`, looks up user excluding `passwordHash`, attaches `req.user` (`401` on missing/invalid/expired token).
  - `authorizeAdmin.js`: Requires `req.user.role === 'admin'` (`403` otherwise). Applied globally to all `/api/admin/*` routes and to `POST /api/matches/:id/simulate`.
- **Rate Limiting**:
  - `authRateLimiter.js` (in-memory `WindowCounter`): Login allows max **`5` failed attempts per `email + ip` per `15 min`** (and **`25` per `ip` per `15 min`** ceiling); resets `email + ip` failures on valid login. Signup allows max **`10` requests per `ip` per `15 min`**. Returns HTTP `429` with `Retry-After`.
  - `rateLimiter.js` (in-memory `SlidingWindowRateLimiter`): Fan chat allows max **`5` messages per user per `10 seconds`** (`HTTP 429` + `Retry-After`).
- **CORS, Proxy & Security Headers (`backend/src/app.js`)**:
  - `app.set('trust proxy', env.NODE_ENV === 'production' ? 1 : false)` trusts Railway's single reverse-proxy hop in production without letting direct dev/test clients spoof `X-Forwarded-For`.
  - Security headers set on every response: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-DNS-Prefetch-Control: off`, `Permissions-Policy: camera=(), geolocation=()`, `Content-Security-Policy: frame-ancestors 'none';`.
  - CORS allows requests with no `Origin`, allows non-production origins, and in production strictly matches comma-separated `CLIENT_URL` entries; blocked origins return **HTTP `403`** (`HttpError`), not `500`.
- **Payload & Secret Hygiene**:
  - Global JSON body limit `1mb`; `/api/voice/transcribe` uses a route-scoped `6mb` parser.
  - `User` JSON strips `passwordHash`; `PushSubscription` JSON strips `keys`; `GET /api/push/vapid-public-key` returns only `VAPID_PUBLIC_KEY`.
  - Offline frontend JWT preservation (`AuthContext.jsx`): unreachable backend keeps the stored JWT in `offline` mode (allowing cached match viewing on `/matches/:id`), while explicit `401`/`403` clears stored credentials immediately.

---

## 8. API Documentation

Base health endpoint: `GET /api/health` → `200 { "status": "ok" }` (public).

### Authentication (`/api/auth`)

| Method | Path | Auth | Request / Params | Response (Actual) |
|---|---|---|---|---|
| `POST` | `/api/auth/signup` | Public (signup rate limit) | `{ name, email, password }` | `201 { token, user }` (`role` forced to `fan`) |
| `POST` | `/api/auth/login` | Public (login rate limit) | `{ email, password }` | `200 { token, user }` (`401` increments failure counter; `429` on lockout) |
| `GET` | `/api/auth/me` | JWT | — | `200 { user }` |

### Matches, Balls & Commentary (`/api/matches`)

| Method | Path | Auth | Request / Params | Response (Actual) |
|---|---|---|---|---|
| `GET` | `/api/matches` | Public | — | `200 { matches }` (sorted live → upcoming → completed; excludes `roster`, `battingStats`, `bowlingStats`, `fallOfWickets`, `completedCycles`, `__v` for fast polling) |
| `GET` | `/api/matches/:id` | Public | `:id` | `200 { match }` (full document + derived `overs`, `runRate`, `requiredRuns`, `isSimulatorRunning`) |
| `GET` | `/api/matches/:id/balls` | Public | Optional `?since=<non-neg int>&limit=<1..1000>` | `200 { balls }` (omitted `since` defaults to `completedCycles.at(-1)?.endSeq ?? 0`) |
| `GET` | `/api/matches/:id/commentaries` | Public | Optional `?since=<non-neg int>&limit=<1..1000>` | `200 { commentaries }` (omitted `since` defaults to active-cycle `endSeq`) |

### Predictions & Leaderboard (`/api/matches`)

| Method | Path | Auth | Request / Params | Response (Actual) |
|---|---|---|---|---|
| `GET` | `/api/matches/:id/predictions` | JWT | `:id` | `200 { predictions, predictionWindow }` |
| `POST` | `/api/matches/:id/predictions` | JWT | `{ innings, over, bucket }` | `201 { prediction }` (`409` if duplicate or over locked) |
| `GET` | `/api/matches/:id/leaderboard` | Public | `:id` (or `'all'`) | `200 { leaderboard }` (`rank`, `userId`, `name`, `totalPoints`, `correctPredictions`, `adjacentPredictions`, `totalPredictions`) |

### Live Chat (`/api/matches`)

| Method | Path | Auth | Request / Params | Response (Actual) |
|---|---|---|---|---|
| `GET` | `/api/matches/:id/chat` | Public | `:id` | `200 { messages }` (approved messages only) |
| `POST` | `/api/matches/:id/chat` | JWT + `5/10s` rate limit | `{ text }` | `201 { message }` (`422` if abusive, `429` if rate-limited) |

### AI Assistant (`/api/matches`)

| Method | Path | Auth | Request / Params | Response (Actual) |
|---|---|---|---|---|
| `GET` | `/api/matches/:id/ask/history` | JWT | Optional `?scope=global` | `200 { messages }` |
| `DELETE` | `/api/matches/:id/ask/history` | JWT | Optional `?scope=global` | `200 { cleared: true }` |
| `POST` | `/api/matches/:id/ask` | JWT | `{ question, conversationKey? }` | `200 { answer, intent, resolvedMatchIds, language }` |

### Innings Summary (`/api/matches`)

| Method | Path | Auth | Request / Params | Response (Actual) |
|---|---|---|---|---|
| `GET` | `/api/matches/:id/summary` | Public | Optional `?innings=1\|2&cycle=<int>` | `200 { summary }` (read-only; returns persisted summary, transient computed preview, or `null`) |
| `POST` | `/api/matches/:id/summary` | JWT | `{ innings?, cycle? }` | `200 { summary }` (regenerates and persists exact 3 highlights) |

### Voice (`/api/voice`)

| Method | Path | Auth | Request / Params | Response (Actual) |
|---|---|---|---|---|
| `GET` | `/api/voice/status` | JWT | — | `200 { configured, available, rateLimited, provider, model }` |
| `POST` | `/api/voice/transcribe` | JWT (`6mb` JSON parser) | `{ audioBase64, mimeType, lang? }` | `200 { transcript, silent, ... }` (`503` with `fallbackRecommended: true` when unavailable) |

### Web Push (`/api/push`)

| Method | Path | Auth | Request / Params | Response (Actual) |
|---|---|---|---|---|
| `GET` | `/api/push/vapid-public-key` | Public | — | `200 { configured, publicKey }` (never returns private key) |
| `GET` | `/api/push/status` | JWT | — | `200 { configured, subscribed, ... }` |
| `POST` | `/api/push/subscribe` | JWT | `{ subscription }` (or raw subscription object) | `201` / `200 { subscribed: true, subscription }` |
| `DELETE` | `/api/push/subscribe` | JWT | `{ endpoint }` or `?endpoint=` | `200` removal result (scoped to requesting `userId`) |

### Admin & Simulator (`/api/admin` & `/api/matches/:id/simulate`)

| Method | Path | Auth | Request / Params | Response (Actual) |
|---|---|---|---|---|
| `GET` | `/api/admin/overview` | JWT + Admin | — | `200 { kpis, aiConfigured, activeSimulators, recentUsers, recentBalls, matches }` |
| `POST` | `/api/admin/matches` | JWT + Admin | `{ teamAName, teamBName, format?, venue?, scheduledAt?, autoStart?, autoResetOnComplete?, maxOvers?, id?, status? }` | `201 { match }` (never creates a `live` match directly) |
| `PATCH` | `/api/admin/matches/:id` | JWT + Admin | Match fields (`status: 'live'` rejected; `demo` protected from stopping/disabling auto-loop) | `200 { match }` |
| `DELETE` | `/api/admin/matches/:id` | JWT + Admin | `:id` (`demo` returns `403`) | `200 { deleted: true, matchId, message }` (stops simulator first, cascades match records) |
| `GET` | `/api/admin/matches/:id/simulator` | JWT + Admin | `:id` | `200 { match, isRunning, wsClientCount, commentaryCount, aiConfigured, recentEvents }` |
| `POST` | `/api/matches/:id/simulate` | JWT + Admin | `{ action: 'start'\|'pause'\|'resume'\|'stop'\|'reset', intervalMs?, autoResetOnComplete? }` | `200` simulator status (`demo` rejects `pause`/`stop` with `403`) |

---

## 9. WebSocket Architecture

- **Endpoint**: `/ws?matchId=<id>&since=<seq>` (implemented via `ws` attached to the Node HTTP server in `backend/src/websocket/websocketServer.js`).
- **Authentication**: **None** (public live match stream by design; `matchId` must exist in MongoDB or socket closes with code `1008`).
- **`since` Validation & Default**:
  - When `since` is supplied, it must match `/^\d+$/` (floats like `1.5`, negatives, or alphanumeric values close immediately with code `1008`).
  - When `since` is **omitted**, the server starts at `highWaterSeq` (latest persisted ball `seq`) to avoid dumping historical deliveries.
  - Explicit `since=0` preserves full historical replay from `seq > 0`.
  - If `since > highWaterSeq` (stale cursor after manual reset of an ordinary match), the `connected` payload includes `cursorReset: true` and realigns `lastSentSeq = highWaterSeq`.
- **Heartbeat**: Server pings connected clients every `30,000 ms`.
- **Message / Event Types**:
  - `connected`: `{ type: 'connected', matchId, since, highWaterSeq, currentCycle, cursorReset? }`
  - `ball`: formatted ball delivery event with monotonic `seq`
  - `commentary`: `{ type: 'commentary', matchId, seq, text, source, createdAt }`
  - `chat`: `{ type: 'chat', matchId, message }`
  - `match_state`: `{ type: 'match_state', match }` (`lastSeq === 0` resets client cursor)
  - `leaderboard_updated`: emitted after over settlement
  - `summary_ready`: `{ type: 'summary_ready', matchId, cycle, innings, summary }` (no `seq`, does not alter replay buffer)

```mermaid
stateDiagram-v2
  [*] --> Connecting: "open /ws?matchId=<id>&since=<seq>"
  Connecting --> Closed1008: "Missing matchId / invalid since / unknown match"
  Connecting --> Replaying: "1. Subscribe + enable buffer\n2. Capture highWaterSeq (H)"
  Replaying --> Streaming: "3. Replay MongoDB (since < seq <= H)\n4. Flush buffered live (seq > H) ascending\n5. isReplaying = false"
  Streaming --> Streaming: "Dedupe ball events where seq <= lastSentSeq\n(local + Redis Pub/Sub)"
  Streaming --> Reconnecting: "Socket close / error"
  Reconnecting --> Connecting: "Exponential backoff (1s -> 8s max)\nsends since=lastSeqRef.current"
```

---

## 10. Deployment Architecture

```mermaid
flowchart LR
  User["User Browser"]
  subgraph Vercel["Vercel (Root: frontend/)"]
    SPA["Built Vite SPA (dist/)"]
    Rewrite["frontend/vercel.json\n1. /api/:path* -> Railway /api/:path*\n2. /(.*) -> /index.html"]
  end
  subgraph Railway["Railway (Root: backend/)"]
    API["Node.js / Express + WS (/ws)"]
    RRedis["Railway Redis (Optional)"]
  end
  Atlas["MongoDB Atlas"]
  Gem["Google Gemini API"]

  User -->|"HTTPS Page Load"| SPA
  User -->|"HTTPS /api/*"| Rewrite
  Rewrite -->|"Proxy"| API
  User <-->|"WSS /ws (VITE_WS_BASE_URL)"| API
  API <--> Atlas
  API <--> RRedis
  API --> Gem
```

### Routing Configuration

- **`frontend/vercel.json`**: Proxies `/api/:path*` to `https://kickbuzz-production.up.railway.app/api/:path*` **before** the `/(.*)` → `/index.html` SPA rewrite.
- **WebSockets**: Vercel rewrites do not proxy WebSocket upgrades, so `VITE_WS_BASE_URL` must point directly to the Railway `wss://` origin.
- **Backend static fallback (`backend/src/app.js`)**: If `frontend/dist/index.html` exists on disk, Express can also serve the built SPA directly (for single-host local runs).

### Required Environment Variable Names (No Values)

**Backend (`backend/.env` / Railway Variables):**
- Core: `PORT`, `NODE_ENV`, `MONGODB_URI`, `JWT_SECRET`, `CLIENT_URL`
- Simulator & Seeded Admin: `SIMULATOR_INTERVAL_MS`, `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`
- AI (optional): `GEMINI_API_KEY`, `GEMINI_MODEL`
- Redis Pub/Sub (optional, G1): `REDIS_URL`, `REDIS_CHANNEL_PREFIX`
- Web Push (optional, Bonus 1): `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`

**Frontend (`frontend/.env` / Vercel Variables):**
- `VITE_API_BASE_URL` (optional; leave empty to use same-origin `/api/*` rewrite on Vercel or Vite proxy locally)
- `VITE_WS_BASE_URL` (required on Vercel; e.g., `wss://<railway-domain>`)

---

## 11. Technical Trade-offs and Design Decisions

Each entry notes whether the rationale is **Verified** from code/comments/specs or **Inferred**.

| Decision | Why It Is Useful | Limitation | Possible Future Improvement | Basis |
|---|---|---|---|---|
| **React + Vite SPA** (instead of Next.js/SSR) | Fast local dev, simple static Vercel hosting, clean separation from stateful WS/simulator backend. | No SSR/SEO; needs explicit `vercel.json` SPA rewrites for deep links. | Keep SPA for live dashboard; add static marketing/landing page only if SEO becomes a goal. | Verified (`frontend/package.json`, `vercel.json`) / Rationale inferred |
| **Express + MongoDB (Mongoose)** | Flexible embedded arrays for match rosters, scorecards, and `completedCycles`; atomic document reads and easy aggregations for leaderboards and historical Ask Match stats. | Non-transactional multi-collection writes (`Ball.create` + `Match.save` reconciled rather than multi-doc ACID everywhere). | Wrap scoring/reset paths in MongoDB replica-set transactions where guaranteed available. | Verified (`models/*.js`, `scoringService.js`) |
| **Native `ws`** (instead of Socket.IO) | Minimal overhead, exact protocol control for `/ws?matchId=<id>&since=<seq>`, simple custom replay buffering. | Manual heartbeat, reconnect backoff, and room management (`MatchSubscriptions`). | Add optional WS auth token support or compression if fan counts grow significantly. | Verified (`websocketServer.js`, `useMatchWebSocket.js`) |
| **Optional Redis Pub/Sub** | Enables horizontal scaling across multiple backend instances while degrading gracefully to local fan-out if Redis is unreachable. | Does not persist events (MongoDB remains source of truth); multi-instance rate limiting is not yet moved to Redis. | Move chat and auth rate-limiter counters to Redis for true multi-instance enforcement. | Verified (`redisPubSub.js`, `server.js`) |
| **Deterministic cricket calculations + fallback templates** | Accurate ball-by-ball math, immediate commentary (`<10ms` local), honest `source: 'fallback'` / `'computed'` labels, zero live-feed blocking during AI outages. | Template commentary is less expressive than LLM commentary during quota cooldowns. | Expand template variety and enable over-wise Gemini batch upgrades on a higher-quota plan. | Verified (`scoringService.js`, `commentaryService.js`, `summaryService.js`) |
| **Gemini quota-aware circuit breaker** | Prevents cascading timeouts and repeated `429` spam when free-tier daily quota (`500 req/day`) is exhausted. | In-process circuit state is per backend instance. | Share circuit cooldown state via Redis and optionally support a secondary configured AI provider. | Verified (`geminiService.js`) |
| **Active-cycle loading + bounded ODI pagination** | Cuts `demo` initial payload from multi-megabyte full history to tens of kilobytes while still loading full 50-over ODIs (`300` + up to `2 × 500` = `1,300` deliveries) and preserving explicit `?since=0` replay. | Matches exceeding `1,300` balls in a single cycle require explicit pagination UI. | Add "Load earlier overs" cursor controls if Test matches or extreme extras are added. | Verified (`matchRoutes.js`, `LiveMatch.jsx`, `useMatchWebSocket.js`) |
| **Offline `localStorage` scorecard cache** | Zero extra DB dependencies, instant repeat paints, survives backend downtime (`MAX_CACHED_BALLS = 250`, `MAX_CACHED_MATCHES = 5`), protects richer snapshots from stripped list projections. | `localStorage` is synchronous and capped (~5 MB per origin), so older balls beyond 250 are trimmed offline. | Migrate offline snapshots to IndexedDB for larger match archives. | Verified (`scorecardCache.js`) |
| **In-memory rate limiting** | Zero external dependencies and sub-millisecond checks before expensive moderation or bcrypt work. | Counters reset on restart and are not shared across multiple backend instances. | Back `SlidingWindowRateLimiter` and `WindowCounter` with Redis sorted sets / `INCR`+`EXPIRE`. | Verified (`rateLimiter.js`, `authRateLimiter.js`) |

---

## 12. Known Limitations and Future Improvements

- **Gemini quota exhaustion (verified):** Free-tier quota (`500 req/day`) hit `429 RESOURCE_EXHAUSTED` during testing. When exhausted, commentary runs in immediate `fallback` mode, Ask Match uses deterministic verified MongoDB lookups, summaries return `computed`, voice STT returns `503` (triggering browser speech recognition fallback), and ambiguous chat moderation fails safely. Live Gemini quality remains **unverified** until quota resets or a higher-tier key is configured.
- **Redis cross-instance verification (local gap):** Local automated test `backend/tests/g1_redis_pubsub.test.js` verifies unreachable-Redis resilience (`PASS`) but skips live multi-instance Pub/Sub when no Redis server runs on `127.0.0.1:6379`. Live Railway Redis cross-instance fan-out is **unverified**.
- **In-memory rate limiters & circuit breaker:** Auth rate limits (`authRateLimiter.js`), chat rate limits (`rateLimiter.js`), and Gemini cooldown state (`geminiService.js`) live in process memory. In multi-instance deployments, users hitting different instances could bypass exact limits or trigger duplicate cooldown probes.
- **Single-simulator-process design:** `simulatorService.js` holds active `setInterval` loops in memory. Running multiple backend instances against the same database should run simulators/scheduler on only one designated worker instance (or use a distributed lock in Redis/MongoDB) to avoid redundant ticks.
- **Offline cache cap:** `scorecardCache.js` stores at most the latest `250` balls per match (`MAX_CACHED_BALLS = 250`) and `5` matches (`MAX_CACHED_MATCHES = 5`). Full scorecard totals (`battingStats`, `bowlingStats`, `fallOfWickets`) remain preserved inside `snapshot.match`.
- **No OTP / email verification or password reset:** Only email+password signup/login with JWT is implemented.
- **Live cloud deployment check:** Deploying the latest `main` changes to Railway and Vercel (and confirming `VITE_WS_BASE_URL`, `NODE_ENV=production`, `CLIENT_URL`, and Vercel `/api/*` rewrite behavior in production) should be re-verified after each deploy.

---

## 13. Local Development Setup

All commands below match the actual `package.json` scripts in root, `backend/package.json`, and `frontend/package.json`.

### Prerequisites

- **Node.js** (project tested on Node v22; supports `node --test` and `node --watch`)
- **npm**
- **MongoDB** (local `mongodb://127.0.0.1:27017` or MongoDB Atlas URI)
- **Redis** *(optional — only needed to test G1 cross-instance Pub/Sub)*

### Installation

```bash
npm --prefix backend install
npm --prefix frontend install
```

### Environment Variables

Create `backend/.env` with at least:

```text
PORT=5000
NODE_ENV=development
MONGODB_URI=<your-mongodb-uri>
JWT_SECRET=<your-jwt-secret>
CLIENT_URL=http://localhost:5173
ADMIN_NAME=<admin-display-name>
ADMIN_EMAIL=<admin-email>
ADMIN_PASSWORD=<admin-password>
# Optional:
GEMINI_API_KEY=<optional-gemini-key>
GEMINI_MODEL=gemini-2.5-flash
REDIS_URL=<optional-redis-url>
REDIS_CHANNEL_PREFIX=krikbuzz
VAPID_PUBLIC_KEY=<optional-vapid-public-key>
VAPID_PRIVATE_KEY=<optional-vapid-private-key>
VAPID_SUBJECT=<optional-mailto-subject>
```

### Seed, Run & Build Commands

| Action | Command |
|---|---|
| **Seed admin + `demo` match** | `npm run seed` *(runs `npm --prefix backend run seed`)* |
| **Start backend (watch mode)** | `npm run dev:backend` *(runs `node --watch src/server.js`)* |
| **Start backend (production)** | `npm run start:backend` *(runs `node src/server.js`)* |
| **Start frontend (Vite dev server)** | `npm run dev:frontend` *(runs `vite`)* |
| **Build frontend production bundle** | `npm run build:frontend` *(runs `vite build` → `frontend/dist/`)* |
| **Preview built frontend** | `npm --prefix frontend run preview` |

### Testing Commands

| Suite | Command |
|---|---|
| **All backend tests** | `npm test` *(runs `node --test tests/*.test.js` in `backend/`)* |
| **Backend tests without live Gemini** (PowerShell) | `$env:GEMINI_API_KEY='replace_with_disabled'; npm test` |
| **Frontend tests** | `node --test frontend/tests/loading_fixes_review.test.js frontend/tests/bonus_offline_pwa.test.js frontend/tests/bonus_voice_ask_match.test.js` |

*(Backend integration tests use isolated temporary test databases — never `krikbuzz_live` — and drop them on completion.)*
