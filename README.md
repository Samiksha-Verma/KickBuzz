# Krikbuzz Live

Real-time, AI-powered cricket match centre built with **React + Vite + Tailwind CSS**, **Node.js + Express + MongoDB (Mongoose)**, native **WebSocket (`ws`)**, and **Google Gemini (`@google/genai`)**.

## Features

- **Google Stitch UI preserved across all 12 screens**:
  - Login & Signup (with stadium visual backdrop)
  - Home / Match Dashboard
  - Live Match Centre (scorecard, recent overs, live ball feed, async AI commentary)
  - Over Predictions (`0-5`, `6-10`, `11+`, server-side over-start locking, 10 / 3 / 0 points)
  - Leaderboard (MongoDB aggregation over settled predictions)
  - Live Chat (5 msgs / 10s rate limit, AI moderation with HTTP 422 rejection)
  - Ask the Match (strict MongoDB-grounded AI assistant)
  - Match / Innings Summary (exactly 3 evidence-based highlights)
  - Admin Overview, Match Management, Simulator Control
- **Single-loop demo match simulator**: generates 1 ball every 3 seconds (`matchId = "demo"`), persists each ball before broadcasting, handles legal balls, wides, no-balls, byes, leg-byes, wickets, innings transitions, and idempotent over settlement.
- **Gap-free WebSocket replay**: `/ws?matchId=<id>&since=<seq>` buffers live events during replay, queries persisted balls in `(since, H]`, flushes buffered events `> H`, and deduplicates strictly by `seq`.

## Exact API Contracts

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | `{ "status": "ok" }` |
| POST | `/api/auth/signup` | Fan signup (`{ email, password, name }`) → `{ token, user }` |
| POST | `/api/auth/login` | Login (`{ email, password }`) → `{ token, user }` |
| GET | `/api/matches` | List matches |
| GET | `/api/matches/:id/balls?since=<seq>` | Persisted balls after `since` → `{ balls: [] }` |
| WS | `/ws?matchId=demo&since=<seq>` | Live ball stream & gap-free replay |
| POST | `/api/matches/:id/predictions` | Submit over prediction (`{ innings, over, bucket }`) |
| GET | `/api/matches/:id/leaderboard` | Aggregated prediction points leaderboard |
| POST | `/api/matches/:id/chat` | Moderated chat (`{ text }`; HTTP 422 for abuse, HTTP 429 for >5/10s) |
| POST | `/api/matches/:id/ask` | Data-grounded AI assistant (`{ question }`) → `{ answer }` |
| POST | `/api/matches/:id/simulate` | Admin-only simulator control (`start`, `pause`, `resume`, `stop`, `reset`) |

## Setup & Running Locally

### 1. Prerequisites
- Node.js 18+ (tested with Node v22)
- MongoDB 7+ or 8+ running locally on `mongodb://127.0.0.1:27017`

### 2. Install Dependencies
```bash
npm --prefix backend install
npm --prefix frontend install
```

### 3. Configure Environment Variables
Copy `.env.example` to `.env` in both `backend/` and `frontend/`:
```env
# backend/.env
PORT=5000
MONGODB_URI=mongodb://127.0.0.1:27017/krikbuzz_live
JWT_SECRET=your_strong_random_secret
GEMINI_API_KEY=your_gemini_api_key
CLIENT_URL=http://localhost:5173
ADMIN_EMAIL=admin@krikbuzz.live
ADMIN_PASSWORD=your_strong_admin_password
```

### 4. Seed Demo Match & Admin Account
```bash
npm run seed
```

### 5. Run Backend & Frontend
```bash
# Terminal 1
npm run dev:backend

# Terminal 2
npm run dev:frontend
```

- Frontend: `http://localhost:5173`
- Backend API: `http://localhost:5000`
- WebSocket: `ws://localhost:5000/ws?matchId=demo&since=0`

### 6. Run Tests
```bash
npm test
```

## Security Notes
- Public signup always assigns `role: "fan"`.
- Admin routes and `POST /api/matches/:id/simulate` verify JWT + persisted `role === "admin"`.
- Password hashes (`bcrypt`) and Gemini API keys never leave the backend.
- `.env` is ignored via `.gitignore`.
