const express = require('express');
const { getSharedRoomsService } = require('../db/roomsService');

function createRoomsRouter(options = {}) {
    const roomsService = options.roomsService || getSharedRoomsService();
    const getLiveGames = options.getLiveGames || (() => global.games || {});
    const getIo = options.getIo || (() => null);
    const router = express.Router();

    function notifyLiveDiscovery() {
        const io = getIo();
        if (!io) return;
        try {
            const Room = require('../controllers/Rooms');
            if (typeof Room.broadcastPublicRooms === 'function') {
                Room.broadcastPublicRooms(io).catch(() => {});
            }
        } catch {
            // ignore
        }
    }

    router.use(express.json({ limit: '32kb' }));

    // GET /api/rooms — list public rooms currently waiting for players
    router.get('/', async (req, res) => {
        try {
            const q = typeof req.query.q === 'string'
                ? req.query.q
                : (typeof req.query.search === 'string' ? req.query.search : '');
            const language = typeof req.query.language === 'string' ? req.query.language.trim().toLowerCase() : 'any';
            const difficulty = typeof req.query.difficulty === 'string' ? req.query.difficulty.trim().toLowerCase() : 'all';
            const limit = req.query.limit ? Number(req.query.limit) : 50;

            const Room = require('../controllers/Rooms');
            const rooms = typeof Room.listDiscoverablePublicRooms === 'function'
                ? await Room.listDiscoverablePublicRooms({ q, language, difficulty, limit })
                : await roomsService.listPublicWaitingRooms({ q, limit });

            res.set('Cache-Control', 'no-store');
            res.json({ ok: true, rooms });
        } catch (err) {
            console.error('[GET /api/rooms]', err);
            res.status(500).json({ ok: false, error: 'Failed to list rooms' });
        }
    });

    // POST /api/rooms — create a public or private room saved to D1
    router.post('/', async (req, res) => {
        try {
            const body = req.body;
            if (!body || typeof body !== 'object' || Array.isArray(body)) {
                return res.status(400).json({ ok: false, error: 'Request body must be a JSON object' });
            }

            // Never trust player_count from frontend
            const {
                player_count: _ignoredCount,
                playerCount: _ignoredCountCamel,
                ...safeBody
            } = body;

            const created = await roomsService.createRoom(safeBody);
            if (!created.ok) {
                return res.status(created.status || 400).json({
                    ok: false,
                    code: created.code,
                    error: created.error,
                });
            }

            notifyLiveDiscovery();
            res.set('Cache-Control', 'no-store');
            return res.status(201).json({
                ok: true,
                room: created.room,
                memberId: created.hostId,
            });
        } catch (err) {
            console.error('[POST /api/rooms]', err);
            return res.status(500).json({ ok: false, error: 'Failed to create room' });
        }
    });

    // POST /api/rooms/quick-join — automatically find and join an open public waiting room
    router.post('/quick-join', async (req, res) => {
        try {
            const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
            const language = typeof body.language === 'string' ? body.language.trim().toLowerCase() : 'any';
            const difficulty = typeof body.difficulty === 'string' ? body.difficulty.trim().toLowerCase() : 'all';

            const Room = require('../controllers/Rooms');
            const candidates = typeof Room.listDiscoverablePublicRooms === 'function'
                ? await Room.listDiscoverablePublicRooms({ language, difficulty, limit: 25 })
                : await roomsService.listPublicWaitingRooms({ limit: 25 });

            const liveGames = getLiveGames();
            for (let i = 0; i < candidates.length; i += 1) {
                const candidate = candidates[i];
                const liveGame = liveGames[candidate.room_code];
                if (liveGame && (liveGame.phase !== 'lobby' || liveGame.started || liveGame.players.size >= liveGame.maxPlayers)) {
                    continue;
                }
                // eslint-disable-next-line no-await-in-loop
                const joined = await roomsService.joinRoomAtomic(candidate.room_code, {
                    playerId: body.playerId || body.sessionId || body.memberKey,
                    sessionId: body.sessionId,
                    name: body.name || body.displayName,
                });
                if (joined.ok) {
                    notifyLiveDiscovery();
                    res.set('Cache-Control', 'no-store');
                    return res.json({
                        ok: true,
                        alreadyJoined: Boolean(joined.alreadyJoined),
                        reconnected: Boolean(joined.reconnected),
                        memberId: joined.memberKey,
                        room: joined.room,
                    });
                }
            }

            res.set('Cache-Control', 'no-store');
            return res.status(404).json({
                ok: false,
                code: 'NO_OPEN_ROOMS',
                error: 'No public waiting rooms available right now',
            });
        } catch (err) {
            console.error('[POST /api/rooms/quick-join]', err);
            return res.status(500).json({ ok: false, error: 'Failed to quick-join room' });
        }
    });

    // GET /api/rooms/:roomCode — fetch room details (public or private by code)
    router.get('/:roomCode', async (req, res) => {
        try {
            const roomCode = roomsService.sanitizeRoomCode(req.params.roomCode);
            if (!roomCode) {
                return res.status(400).json({ ok: false, code: 'INVALID_ROOM_CODE', error: 'Invalid room code format' });
            }
            const room = await roomsService.getRoomByCode(roomCode);
            if (!room) {
                return res.status(404).json({ ok: false, code: 'ROOM_NOT_FOUND', error: 'Room not found or expired' });
            }
            res.set('Cache-Control', 'no-store');
            return res.json({ ok: true, room });
        } catch (err) {
            console.error('[GET /api/rooms/:roomCode]', err);
            return res.status(500).json({ ok: false, error: 'Failed to load room details' });
        }
    });

    // POST /api/rooms/:roomCode/join — server-validated atomic room join
    router.post('/:roomCode/join', async (req, res) => {
        try {
            const roomCode = roomsService.sanitizeRoomCode(req.params.roomCode);
            if (!roomCode) {
                return res.status(400).json({ ok: false, code: 'INVALID_ROOM_CODE', error: 'Invalid room code format' });
            }
            const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};

            // Check live room capacity if active in-memory Socket.IO state exists
            const liveGames = getLiveGames();
            const liveGame = liveGames[roomCode];
            if (liveGame && liveGame.phase !== 'lobby' && !body.sessionId) {
                return res.status(409).json({
                    ok: false,
                    code: 'ROOM_NOT_WAITING',
                    error: 'Game is already in progress',
                });
            }

            const result = await roomsService.joinRoomAtomic(roomCode, {
                playerId: body.playerId || body.sessionId || body.memberKey,
                sessionId: body.sessionId,
                name: body.name || body.displayName,
            });

            if (!result.ok) {
                return res.status(result.status || 409).json({
                    ok: false,
                    code: result.code,
                    error: result.error,
                });
            }

            notifyLiveDiscovery();
            res.set('Cache-Control', 'no-store');
            return res.json({
                ok: true,
                alreadyJoined: Boolean(result.alreadyJoined),
                reconnected: Boolean(result.reconnected),
                memberId: result.memberKey,
                room: result.room,
            });
        } catch (err) {
            console.error('[POST /api/rooms/:roomCode/join]', err);
            return res.status(500).json({ ok: false, error: 'Failed to join room' });
        }
    });

    // POST /api/rooms/:roomCode/leave — server-validated room leave
    router.post('/:roomCode/leave', async (req, res) => {
        try {
            const roomCode = roomsService.sanitizeRoomCode(req.params.roomCode);
            if (!roomCode) {
                return res.status(400).json({ ok: false, code: 'INVALID_ROOM_CODE', error: 'Invalid room code format' });
            }
            const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
            const result = await roomsService.leaveRoomAtomic(roomCode, {
                playerId: body.playerId || body.sessionId || body.memberKey,
                sessionId: body.sessionId,
            });

            if (!result.ok) {
                return res.status(result.status || 400).json({
                    ok: false,
                    code: result.code,
                    error: result.error,
                });
            }

            notifyLiveDiscovery();
            res.set('Cache-Control', 'no-store');
            return res.json({
                ok: true,
                removed: Boolean(result.removed),
                roomDeleted: Boolean(result.roomDeleted),
                room: result.room,
            });
        } catch (err) {
            console.error('[POST /api/rooms/:roomCode/leave]', err);
            return res.status(500).json({ ok: false, error: 'Failed to leave room' });
        }
    });

    return router;
}

module.exports = { createRoomsRouter };
