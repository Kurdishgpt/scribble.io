# WenaKesh Cloudflare D1 Deployment Guide

This project integrates **Cloudflare D1 (SQLite)** for persistent multiplayer room metadata alongside **Durable Objects / WebSockets** for real-time drawing, chat, and gameplay state.

## 1. Prerequisites

- Node.js 22+
- Wrangler CLI (`npm i -g wrangler` or `npx wrangler`)
- A Cloudflare account

## 2. Create the D1 Database

```bash
npx wrangler d1 create wenakesh-rooms
```

Copy the returned `database_id` into `wrangler.jsonc` under `d1_databases[0].database_id`.

## 3. Apply Database Migrations

Local development D1:

```bash
npx wrangler d1 migrations apply wenakesh-rooms --local
```

Production D1:

```bash
npx wrangler d1 migrations apply wenakesh-rooms --remote
```

Migration file: `migrations/0001_create_rooms.sql`

Creates:
- `rooms` (`id`, `room_code`, `room_name`, `host_id`, `player_count`, `max_players`, `status`, `visibility`, `settings_json`, `created_at`, `updated_at`, `expires_at`)
- `room_members` (`room_id`, `member_key`, `display_name`, `role`, `disconnected`, `joined_at`, `last_seen_at`, `grace_expires_at`)
- Indexes on `room_code`, `status`, `visibility`, `expires_at`, and public waiting room discovery

## 4. Deploy Cloudflare Worker + Durable Object

```bash
npx wrangler deploy
```

Worker entrypoint: `cloudflare/worker.mjs`
Durable Object class: `GameRoomDO` (`cloudflare/GameRoomDO.mjs`)

Scheduled cron (`*/5 * * * *`) automatically purges expired rooms and expired disconnect grace holds from D1.

## 5. Node.js Express + Socket.IO Runtime Configuration

When running the Node.js server (`npm start` on port `3000`):

- Without Cloudflare D1 credentials, `db/d1Client.js` runs the exact `migrations/0001_create_rooms.sql` schema on local SQLite (`SQLITE_DB_PATH` or `data/wenakesh.sqlite`).
- To connect the Node.js server directly to your remote Cloudflare D1 database over the D1 REST API, set these server-side environment variables (never expose them to client code):

```env
CLOUDFLARE_ACCOUNT_ID=your_account_id
CLOUDFLARE_D1_DATABASE_ID=your_d1_database_id
CLOUDFLARE_API_TOKEN=your_d1_api_token
```

## 6. Room Discovery API

- `GET /api/rooms` — list `PUBLIC`, `WAITING`, non-full, unexpired rooms (`?q=` search supported)
- `POST /api/rooms` — create a room (`PUBLIC` or `PRIVATE`)
- `GET /api/rooms/:roomCode` — fetch sanitized room metadata by code
- `POST /api/rooms/:roomCode/join` — join room with atomic capacity & duplicate-join guards
- `POST /api/rooms/:roomCode/leave` — leave room with atomic player count & host transfer updates
