import {
    createRoom,
    listPublicWaitingRooms,
    getRoomByCode,
    cleanupExpiredRooms,
    sanitizeRoomCode,
} from './d1RoomsRepository.mjs';
import { GameRoomDO } from './GameRoomDO.mjs';
import { DiscoveryHubDO } from './DiscoveryHubDO.mjs';

export { GameRoomDO, DiscoveryHubDO };

function jsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
        },
    });
}

function getRoomStub(env, roomCode) {
    const id = env.GAME_ROOM.idFromName(roomCode);
    return env.GAME_ROOM.get(id);
}

function getDiscoveryStub(env) {
    if (!env.DISCOVERY_HUB) return null;
    const id = env.DISCOVERY_HUB.idFromName('global');
    return env.DISCOVERY_HUB.get(id);
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const path = url.pathname;

        if (request.method === 'GET' && path === '/api/health') {
            return jsonResponse({ ok: true, runtime: 'cloudflare-workers-d1' });
        }

        // Live Room Discovery WebSocket -> DiscoveryHubDO
        if (path === '/ws/discovery' && request.headers.get('Upgrade') === 'websocket') {
            const hub = getDiscoveryStub(env);
            if (!hub) {
                return jsonResponse({ ok: false, error: 'Discovery hub not configured' }, 503);
            }
            return hub.fetch(request);
        }

        // WebSocket live gameplay connection -> GameRoomDO
        const wsMatch = path.match(/^\/ws\/([A-Za-z0-9]{4,12})$/);
        if (wsMatch && request.headers.get('Upgrade') === 'websocket') {
            const roomCode = sanitizeRoomCode(wsMatch[1]);
            if (!roomCode) {
                return jsonResponse({ ok: false, error: 'Invalid room code' }, 400);
            }
            const stub = getRoomStub(env, roomCode);
            const targetUrl = new URL(request.url);
            targetUrl.searchParams.set('roomCode', roomCode);
            return stub.fetch(new Request(targetUrl.toString(), request));
        }

        // GET /api/rooms — list public waiting rooms accepting players
        if (request.method === 'GET' && path === '/api/rooms') {
            const q = url.searchParams.get('q') || url.searchParams.get('search') || '';
            const limit = url.searchParams.get('limit') || '50';
            const language = (url.searchParams.get('language') || 'any').trim().toLowerCase();
            const difficulty = (url.searchParams.get('difficulty') || 'all').trim().toLowerCase();

            let rooms = await listPublicWaitingRooms(env.DB, { q, limit });
            if (language !== 'any' || difficulty !== 'all') {
                rooms = rooms.filter((r) => {
                    const s = r.settings || {};
                    if (language !== 'any' && s.language && s.language !== language) return false;
                    if (difficulty !== 'all' && s.difficulty && s.difficulty !== difficulty) return false;
                    return true;
                });
            }
            return jsonResponse({ ok: true, rooms });
        }

        // POST /api/rooms — create a room in D1 & initialize Durable Object
        if (request.method === 'POST' && path === '/api/rooms') {
            let body;
            try {
                body = await request.json();
            } catch {
                return jsonResponse({ ok: false, error: 'Invalid JSON request body' }, 400);
            }
            if (!body || typeof body !== 'object' || Array.isArray(body)) {
                return jsonResponse({ ok: false, error: 'Request body must be a JSON object' }, 400);
            }

            // Never trust player_count from frontend
            const { player_count: _ignored, playerCount: _ignored2, ...safeInput } = body;
            const created = await createRoom(env.DB, safeInput);
            if (!created.ok) {
                return jsonResponse({ ok: false, code: created.code, error: created.error }, created.status || 400);
            }

            const stub = getRoomStub(env, created.room.room_code);
            await stub.fetch(new Request('https://do.internal/internal/init', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(created.rawRoom),
            }));

            return jsonResponse({
                ok: true,
                room: created.room,
                memberId: created.hostId,
            }, 201);
        }

        // POST /api/rooms/quick-join — match into an open waiting public room safely via Durable Object
        if (request.method === 'POST' && path === '/api/rooms/quick-join') {
            let body = {};
            try {
                body = await request.json();
            } catch {
                body = {};
            }
            const language = typeof body.language === 'string' ? body.language.trim().toLowerCase() : 'any';
            const difficulty = typeof body.difficulty === 'string' ? body.difficulty.trim().toLowerCase() : 'all';

            let candidates = await listPublicWaitingRooms(env.DB, { limit: 25 });
            if (language !== 'any' || difficulty !== 'all') {
                candidates = candidates.filter((r) => {
                    const s = r.settings || {};
                    if (language !== 'any' && s.language && s.language !== language) return false;
                    if (difficulty !== 'all' && s.difficulty && s.difficulty !== difficulty) return false;
                    return true;
                });
            }

            for (let i = 0; i < candidates.length; i += 1) {
                const candidate = candidates[i];
                const stub = getRoomStub(env, candidate.room_code);
                // eslint-disable-next-line no-await-in-loop
                const joinRes = await stub.fetch(new Request('https://do.internal/internal/join', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        roomCode: candidate.room_code,
                        playerId: body && (body.playerId || body.sessionId || body.memberKey),
                        sessionId: body && body.sessionId,
                        name: body && body.name,
                    }),
                }));
                if (joinRes.ok) {
                    return joinRes;
                }
            }

            return jsonResponse({
                ok: false,
                code: 'NO_OPEN_ROOMS',
                error: 'No public waiting rooms available right now',
            }, 404);
        }

        // GET /api/rooms/:roomCode — fetch room details (public or private by code)
        const getMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{4,12})$/);
        if (request.method === 'GET' && getMatch) {
            const roomCode = sanitizeRoomCode(getMatch[1]);
            if (!roomCode) {
                return jsonResponse({ ok: false, error: 'Invalid room code' }, 400);
            }
            const room = await getRoomByCode(env.DB, roomCode);
            if (!room) {
                return jsonResponse({ ok: false, code: 'ROOM_NOT_FOUND', error: 'Room not found or expired' }, 404);
            }
            return jsonResponse({ ok: true, room });
        }

        // POST /api/rooms/:roomCode/join — join room serialized through Durable Object + D1
        const joinMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{4,12})\/join$/);
        if (request.method === 'POST' && joinMatch) {
            const roomCode = sanitizeRoomCode(joinMatch[1]);
            if (!roomCode) {
                return jsonResponse({ ok: false, error: 'Invalid room code' }, 400);
            }
            let body = {};
            try {
                body = await request.json();
            } catch {
                body = {};
            }
            const stub = getRoomStub(env, roomCode);
            return stub.fetch(new Request('https://do.internal/internal/join', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    roomCode,
                    playerId: body && (body.playerId || body.sessionId || body.memberKey),
                    sessionId: body && body.sessionId,
                    name: body && body.name,
                }),
            }));
        }

        // POST /api/rooms/:roomCode/leave — leave room serialized through Durable Object + D1
        const leaveMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{4,12})\/leave$/);
        if (request.method === 'POST' && leaveMatch) {
            const roomCode = sanitizeRoomCode(leaveMatch[1]);
            if (!roomCode) {
                return jsonResponse({ ok: false, error: 'Invalid room code' }, 400);
            }
            let body = {};
            try {
                body = await request.json();
            } catch {
                body = {};
            }
            const stub = getRoomStub(env, roomCode);
            return stub.fetch(new Request('https://do.internal/internal/leave', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    roomCode,
                    playerId: body && (body.playerId || body.sessionId || body.memberKey),
                    sessionId: body && body.sessionId,
                }),
            }));
        }

        return jsonResponse({ ok: false, error: 'Not found' }, 404);
    },

    async scheduled(event, env) {
        const res = await cleanupExpiredRooms(env.DB, Date.now());
        if (res && (res.deletedRooms > 0 || res.expiredMembersSwept > 0)) {
            const hub = getDiscoveryStub(env);
            if (hub) {
                await hub.fetch(new Request('https://discovery.internal/internal/notify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({}),
                })).catch(() => {});
            }
        }
    },
};
