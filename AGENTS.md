# AGENTS.md

## Commands
- `npm run dev` — run app server (`tsx server.ts`, default `PORT=3000`, serves API + Vite middleware/build as configured).
- `npm run build` — `vite build && node scripts/ensure-opencode.mjs`.
- `npm run lint` — typecheck only (`tsc --noEmit`).
- `npm run lint:eslint` / `npm run lint:all` — ESLint / typecheck+ESLint.
- No test script is configured; check with the user before assuming a test runner.
- Local stack: `./start-local.sh` (starts opencode serve on `127.0.0.1:4096` then `server.ts`). `./start.sh` also launches the 8788 chat UI supervisor.

## Architecture (non-obvious)
- Two UIs in this repo:
  - Main app: React 19 + Vite 8 + Tailwind 4 (`src/`, entry `src/main.tsx` -> `src/App.tsx`) with Express backend in `server.ts` + `server/*.ts`.
  - Standalone OpenCode chat UI: `chatui/server.mjs` (Express proxy/SSE bridge) + `chatui/public/index.html` (single-file frontend). Served on `CHAT_PORT=8788` (`scripts/chatui-8788.sh` supervises/restarts it). It talks to OpenCode at `OPENCODE_SERVER_URL` (default `http://127.0.0.1:4096`).
- `server.ts` is the main backend entry (large). Domain logic lives under `server/` (Gemini/OpenRouter/OpenCode runtime, MCP/device bridge, Islamic/M3U routes, chat logs). Keep new backend logic in `server/` modules, not inline in the UI.
- `vite.config.ts` includes PWA (`vite-plugin-pwa`) and Tailwind; PWA assets live in `public/`.

## Project quirks / gotchas
- Ports/env: app `3000`, OpenCode serve `4096`, chat UI `8788`. `CHAT_TOKEN` gates chat UI API (`scripts/chatui-8788.sh` defaults to `midad-ra7man-8788`); keep token handling intact.
- `chatui` keeps browser session id in `localStorage` (`chat_session`) and bridges to an OpenCode session on 4096; avoid breaking session resume across restarts.
- `dev-dist/`, `dist/`, `node_modules/`, `.midad-shared/` are generated/runtime; do not hand-edit.
- No `.github` workflows or existing agent-rule files were found; `README.md` and `docs/` are the product docs.
