# Krikbuzz Live

A mobile-first live cricket match centre for the India AI Open Round 2 brief. It includes a React client, an Express API, a persistent SQLite match store and a WebSocket hub for the always-live `demo` match.

## Run locally

Requirements: Node.js 22 or later and npm.

1. Install the API dependencies and create its local environment file:

   ```powershell
   cd backend
   npm ci
   Copy-Item .env.example .env
   ```

2. Edit `backend/.env`. Set `JWT_SECRET` to a random value with at least 32 characters. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD`; the admin password must be at least 12 characters.

   Generate a JWT secret with:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

3. Start the API:

   ```powershell
   npm run dev
   ```

4. In another terminal, install and start the React app:

   ```powershell
   cd frontend
   npm ci
   npm run dev
   ```

   Open the Vite URL (normally `http://localhost:5173`). The development proxy forwards `/api` and `/ws` to the API on port 4000.

5. Create a fan account using **Create an account**. Sign in as admin with the `ADMIN_EMAIL` and `ADMIN_PASSWORD` values from `backend/.env`.

SQLite data is written to `backend/data/krikbuzz.sqlite` by default and is excluded from source control. The match simulator begins when the API starts and emits a ball every 2 seconds.

## Test and build

```powershell
cd backend
npm test
```

```powershell
cd frontend
npm run build
```

The API tests cover the health/auth contracts, role checks, legal/illegal delivery scoring, innings limits and chase completion, early-over prediction settlement, expanded leaderboard data, public grounded Q&A, chat moderation/rate limits, admin message blocking and WebSocket sequence replay.

## Deploy

The root `Dockerfile` builds the frontend and runs it from the API service, so the application uses one origin. The production service needs a **persistent disk** mounted at `/var/data`; the database path is set to `/var/data/krikbuzz.sqlite`.

### Vercel frontend

The repository root is configured as an npm workspace so Vercel can build directly from `/`. `vercel.json` configures `npm ci`, the root build command and the `dist` output directory. Import the repository with `/` as the Root Directory, or leave the existing root selection unchanged.

Production builds default to the API at `https://krickbuzz.onrender.com`; set `VITE_API_URL` to another backend origin (without `/api`) to override it. The Render Blueprint allows `https://krickbuzz.vercel.app` through `WEB_ORIGIN`; update that setting if the frontend uses a different origin. A static Vercel frontend alone does not provide the API, WebSocket hub, simulator, or persistent SQLite storage; deploy those using the Render/Docker setup below.

### Render

1. Push this folder to a public GitHub repository.
2. In Render, create a Blueprint from that repository and review `render.yaml`.
3. Provide `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` when prompted. Render generates `JWT_SECRET`.
4. Optionally set `GROQ_API_KEY` to enable provider-backed commentary and AI chat moderation. The default `GROQ_MODEL` is `openai/gpt-oss-120b`; update any previously configured model ID in the Render environment settings.
5. Keep the persistent disk attached to the service. Do not scale this SQLite-backed service to multiple instances.

### Docker

Build from the repository root:

```powershell
docker build -t krikbuzz-live .
```

Run with persistent local data and your own secrets:

```powershell
docker run --name krikbuzz-live -p 4000:4000 `
  -e JWT_SECRET="replace-with-a-random-secret-of-at-least-32-characters" `
  -e ADMIN_EMAIL="admin@example.com" `
  -e ADMIN_PASSWORD="replace-with-a-strong-password" `
  -v krikbuzz-data:/var/data `
  krikbuzz-live
```

Open `http://localhost:4000`. Set `GROQ_API_KEY` on the container to enable provider-backed AI.

## Test accounts

- **Fan:** create an account from the sign-up form; there is no shared default fan password.
- **Admin:** the email and password supplied as `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Admin accounts are bootstrapped by the API and cannot be self-selected at sign-up.

## Feature status

| Area | Status |
| --- | --- |
| Auth and roles | Fan sign-up/login, bcrypt password hashes, expiring bearer JWTs, server-side role checks, environment-bootstrapped admin |
| Live match | Persisted sequence, legal-ball score/overs/run rate, T20 innings limits, chase targets/results and a continuously cycling demo simulator |
| Realtime | WebSocket fan-out; `since` replays stored deliveries in sequence before the connection joins live subscribers |
| Predictions | One per fan/cycle/innings/over, closed at over start, scored 10/3/0 when the over or innings ends |
| Chat | Persisted fan chat, 5 accepted messages per user per 10 seconds, abuse filter, live updates and admin hide action |
| Ask the match | Answers supported scorecard questions from SQLite; unsupported questions receive a refusal instead of invented stats |
| Commentary | Immediate data-only commentary for every ball; optional Groq commentary is generated asynchronously |
| Deployment | Docker image, Render Blueprint and persistent SQLite disk configuration |
| Not included | Redis multi-instance fan-out, a real-world match feed, push notifications or cross-device PWA support |

## AI usage log

- **Ball commentary:** when `GROQ_API_KEY` is configured, the API sends only the delivery fields to Groq after broadcasting the ball. The delivery is stored and sent to fans first; provider latency never delays the feed. A deterministic data-only line is stored immediately and remains if the provider is not configured or its request fails.
- **Chat moderation:** Groq screens messages when configured, with a small local abuse filter applied first. If the configured provider is unavailable, the API returns `503` rather than silently accepting an unchecked message. Without a key, only the local filter is available.
- **Ask the match:** answers are generated from local SQL queries and a small set of supported question patterns. No LLM is asked to produce numeric match facts; unsupported questions are explicitly refused.

## Important production notes

- Keep `.env` files, admin passwords and provider keys out of Git. Change the generated JWT secret if it is ever exposed.
- SQLite persistence depends on the attached disk. Back up the disk before destructive redeploys.
- The WebSocket fan-out and simulator are single-process. Use one instance; Redis/Postgres are needed before horizontal scaling.
- This simulator is a product demo, not a live feed or a prediction of a real match.
