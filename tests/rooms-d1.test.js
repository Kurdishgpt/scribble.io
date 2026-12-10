const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const tempDbPath = path.join(os.tmpdir(), `wenakesh-d1-test-${Date.now()}-${process.pid}.sqlite`);
process.env.SQLITE_DB_PATH = tempDbPath;

const {
    createD1Client,
    getSharedD1Client,
    getRemoteD1Config,
    RemoteCloudflareD1Client,
} = require('../db/d1Client');
const { createRoomsService, getSharedRoomsService } = require('../db/roomsService');
const { createRoomsRouter } = require('../routes/roomsApi');
const Room = require('../controllers/Rooms');
const Game = require('../controllers/Game');
const Disconnect = require('../controllers/Disconnect');

function createMockIo() {
    const socketsMap = new Map();
    const adapterRooms = new Map();
    const emitted = [];

    const io = {
        of() {
            return {
                sockets: socketsMap,
                adapter: { rooms: adapterRooms },
            };
        },
        to(target) {
            return {
                emit(event, payload) {
                    emitted.push({ target, event, payload });
                    const members = adapterRooms.get(target);
                    if (members) {
                        members.forEach((sid) => {
                            const s = socketsMap.get(sid);
                            if (s) s._events.push({ event, payload });
                        });
                    }
                },
            };
        },
        emit(event, payload) {
            emitted.push({ target: '*', event, payload });
        },
        _sockets: socketsMap,
        _adapterRooms: adapterRooms,
        _emitted: emitted,
    };

    function createSocket(id, sessionId = '') {
        const events = [];
        const joinedRooms = new Set();
        const socket = {
            id,
            sessionId,
            roomID: null,
            player: null,
            emit(event, payload) {
                events.push({ event, payload });
            },
            join(room) {
                joinedRooms.add(room);
                if (!adapterRooms.has(room)) adapterRooms.set(room, new Set());
                adapterRooms.get(room).add(id);
            },
            leave(room) {
                joinedRooms.delete(room);
                const set = adapterRooms.get(room);
                if (set) {
                    set.delete(id);
                    if (set.size === 0) adapterRooms.delete(room);
                }
            },
            to(target) {
                return {
                    emit(event, payload) {
                        emitted.push({ from: id, target, event, payload });
                    },
                };
            },
            broadcast: {
                to(target) {
                    return {
                        emit(event, payload) {
                            emitted.push({ from: id, target, event, payload });
                        },
                    };
                },
            },
            _events: events,
            _joinedRooms: joinedRooms,
        };
        socketsMap.set(id, socket);
        return socket;
    }

    return { io, createSocket };
}

async function requestJson(baseUrl, method, route, body = null) {
    const res = await fetch(`${baseUrl}${route}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    return { status: res.status, data };
}

describe('WenaKesh Cloudflare D1 Multiplayer Rooms', () => {
    let server;
    let baseUrl;
    let roomsService;

    before(async () => {
        const client = getSharedD1Client();
        roomsService = getSharedRoomsService();
        assert.equal(client.mode, 'local-sqlite-d1');

        const app = express();
        app.use('/api/rooms', createRoomsRouter({ roomsService }));
        server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    beforeEach(async () => {
        global.games = {};
        global.publicQueue = [];
        const db = getSharedD1Client();
        await db.prepare('DELETE FROM room_members').run();
        await db.prepare('DELETE FROM rooms').run();
    });

    after(async () => {
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }
        const db = getSharedD1Client();
        db.close();
        for (const suffix of ['', '-wal', '-shm']) {
            try {
                fs.unlinkSync(`${tempDbPath}${suffix}`);
            } catch {
                // ignore missing wal/shm
            }
        }
    });

    it('1. creates PUBLIC and PRIVATE rooms, ignores client player_count, and hides private info', async () => {
        const pubRes = await requestJson(baseUrl, 'POST', '/api/rooms', {
            room_name: 'Kurdish Fun Room',
            max_players: 6,
            visibility: 'PUBLIC',
            host_id: 'secret-host-token-123',
            player_count: 999,
        });
        assert.equal(pubRes.status, 201);
        assert.equal(pubRes.data.ok, true);
        assert.equal(pubRes.data.room.room_name, 'Kurdish Fun Room');
        assert.equal(pubRes.data.room.visibility, 'PUBLIC');
        assert.equal(pubRes.data.room.status, 'WAITING');
        assert.equal(pubRes.data.room.player_count, 1);
        assert.equal(pubRes.data.room.max_players, 6);
        assert.match(pubRes.data.room.room_code, /^[A-Z0-9]{6}$/);
        assert.equal('host_id' in pubRes.data.room, false);

        const privRes = await requestJson(baseUrl, 'POST', '/api/rooms', {
            room_name: 'Secret Friends',
            max_players: 4,
            visibility: 'PRIVATE',
            host_id: 'secret-host-token-456',
        });
        assert.equal(privRes.status, 201);
        assert.equal(privRes.data.room.visibility, 'PRIVATE');

        const lookupPriv = await requestJson(baseUrl, 'GET', `/api/rooms/${privRes.data.room.room_code}`);
        assert.equal(lookupPriv.status, 200);
        assert.equal(lookupPriv.data.room.room_code, privRes.data.room.room_code);
        assert.equal('host_id' in lookupPriv.data.room, false);
    });

    it('2. searches available rooms (only WAITING, PUBLIC, open slots, unexpired)', async () => {
        await requestJson(baseUrl, 'POST', '/api/rooms', {
            room_name: 'Open Public Alpha',
            visibility: 'PUBLIC',
            max_players: 4,
            host_id: 'host-a',
        });
        await requestJson(baseUrl, 'POST', '/api/rooms', {
            room_name: 'Hidden Private Room',
            visibility: 'PRIVATE',
            max_players: 4,
            host_id: 'host-b',
        });

        const fullCreated = await requestJson(baseUrl, 'POST', '/api/rooms', {
            room_name: 'Soon Full Public',
            visibility: 'PUBLIC',
            max_players: 2,
            host_id: 'host-c',
        });
        await requestJson(baseUrl, 'POST', `/api/rooms/${fullCreated.data.room.room_code}/join`, {
            playerId: 'player-c2',
        });

        const playingCreated = await requestJson(baseUrl, 'POST', '/api/rooms', {
            room_name: 'Already Playing Public',
            visibility: 'PUBLIC',
            max_players: 6,
            host_id: 'host-d',
        });
        await roomsService.updateRoomStatus(playingCreated.data.room.room_code, 'PLAYING');

        await roomsService.createRoom({
            room_name: 'Expired Public Room',
            visibility: 'PUBLIC',
            max_players: 6,
            host_id: 'host-e',
            expires_at: Date.now() - 5000,
        });

        const listRes = await requestJson(baseUrl, 'GET', '/api/rooms');
        assert.equal(listRes.status, 200);
        assert.equal(listRes.data.rooms.length, 1);
        assert.equal(listRes.data.rooms[0].room_name, 'Open Public Alpha');

        const searchRes = await requestJson(baseUrl, 'GET', '/api/rooms?q=Alpha');
        assert.equal(searchRes.data.rooms.length, 1);
        const missRes = await requestJson(baseUrl, 'GET', '/api/rooms?q=Nonexistent');
        assert.equal(missRes.data.rooms.length, 0);
    });

    it('3. handles joining, duplicate-join protection, leaving, and empty room cleanup', async () => {
        const created = await requestJson(baseUrl, 'POST', '/api/rooms', {
            room_name: 'Join Leave Room',
            visibility: 'PRIVATE',
            max_players: 4,
            host_id: 'player-host',
        });
        const code = created.data.room.room_code;

        const join2 = await requestJson(baseUrl, 'POST', `/api/rooms/${code}/join`, {
            playerId: 'player-2',
            name: 'Zana',
        });
        assert.equal(join2.status, 200);
        assert.equal(join2.data.room.player_count, 2);

        // Duplicate join for same playerId must be idempotent and NOT double-count
        const dupJoin = await requestJson(baseUrl, 'POST', `/api/rooms/${code}/join`, {
            playerId: 'player-2',
            name: 'Zana',
        });
        assert.equal(dupJoin.status, 200);
        assert.equal(dupJoin.data.alreadyJoined, true);
        assert.equal(dupJoin.data.room.player_count, 2);

        // Host leaves -> player_count drops to 1 and room persists
        const hostLeave = await requestJson(baseUrl, 'POST', `/api/rooms/${code}/leave`, {
            playerId: 'player-host',
        });
        assert.equal(hostLeave.status, 200);
        assert.equal(hostLeave.data.room.player_count, 1);
        assert.equal(hostLeave.data.roomDeleted, false);

        // Last player leaves -> room is removed
        const lastLeave = await requestJson(baseUrl, 'POST', `/api/rooms/${code}/leave`, {
            playerId: 'player-2',
        });
        assert.equal(lastLeave.status, 200);
        assert.equal(lastLeave.data.roomDeleted, true);

        const afterGet = await requestJson(baseUrl, 'GET', `/api/rooms/${code}`);
        assert.equal(afterGet.status, 404);
    });

    it('4. rejects joining a full room', async () => {
        const created = await requestJson(baseUrl, 'POST', '/api/rooms', {
            room_name: 'Two Seat Room',
            visibility: 'PUBLIC',
            max_players: 2,
            host_id: 'seat-1',
        });
        const code = created.data.room.room_code;

        const second = await requestJson(baseUrl, 'POST', `/api/rooms/${code}/join`, {
            playerId: 'seat-2',
        });
        assert.equal(second.status, 200);
        assert.equal(second.data.room.is_full, true);

        const third = await requestJson(baseUrl, 'POST', `/api/rooms/${code}/join`, {
            playerId: 'seat-3',
        });
        assert.equal(third.status, 409);
        assert.equal(third.data.code, 'ROOM_FULL');
    });

    it('5. handles simultaneous concurrent join requests safely without exceeding capacity', async () => {
        const created = await requestJson(baseUrl, 'POST', '/api/rooms', {
            room_name: 'Concurrency Arena',
            visibility: 'PUBLIC',
            max_players: 3,
            host_id: 'conc-host',
        });
        const code = created.data.room.room_code;

        const contenders = Array.from({ length: 12 }, (_, idx) => requestJson(
            baseUrl,
            'POST',
            `/api/rooms/${code}/join`,
            { playerId: `racer-${idx}`, name: `Racer ${idx}` },
        ));

        const results = await Promise.all(contenders);
        const successes = results.filter((r) => r.status === 200 && r.data.ok);
        const rejections = results.filter((r) => r.status === 409 && r.data.code === 'ROOM_FULL');

        assert.equal(successes.length, 2);
        assert.equal(rejections.length, 10);

        const finalRoom = await requestJson(baseUrl, 'GET', `/api/rooms/${code}`);
        assert.equal(finalRoom.status, 200);
        assert.equal(finalRoom.data.room.player_count, 3);
        assert.equal(finalRoom.data.room.max_players, 3);
    });

    it('6. updates D1 room status through WAITING -> STARTING -> PLAYING -> FINISHED and blocks new HTTP lobby joins mid-match', async () => {
        const { io, createSocket } = createMockIo();
        const hostSocket = createSocket('sock-host', 'sess-host-1');
        const guestSocket = createSocket('sock-guest', 'sess-guest-2');

        await new Room(io, hostSocket).createPublicRoom({
            name: 'Dara',
            avatar: 'fox',
            sessionId: 'sess-host-1',
            settings: { rounds: 1, time: 30, maxPlayers: 4, autoStart: false },
        });
        const createdEvt = hostSocket._events.find((e) => e.event === 'newPrivateRoom');
        assert.ok(createdEvt);
        const code = createdEvt.payload.gameID;

        let d1Room = await roomsService.getRoomByCode(code);
        assert.equal(d1Room.status, 'WAITING');
        assert.equal(d1Room.visibility, 'PUBLIC');
        assert.equal(d1Room.player_count, 1);

        await new Room(io, guestSocket).joinRoom({
            id: code,
            sessionId: 'sess-guest-2',
            player: { name: 'Lana', avatar: 'cat' },
        });

        d1Room = await roomsService.getRoomByCode(code);
        assert.equal(d1Room.player_count, 2);

        const gameController = new Game(io, hostSocket);
        const runPromise = gameController.startRoomGame(code);
        // Let synchronous start + D1 status updates settle
        await new Promise((r) => setTimeout(r, 40));

        d1Room = await roomsService.getRoomByCode(code);
        assert.equal(d1Room.status, 'PLAYING');

        // Public API search must exclude PLAYING rooms and reject lobby join
        const searchRes = await requestJson(baseUrl, 'GET', '/api/rooms');
        assert.equal(searchRes.data.rooms.some((r) => r.room_code === code), false);

        const lateHttpJoin = await requestJson(baseUrl, 'POST', `/api/rooms/${code}/join`, {
            playerId: 'late-comer',
        });
        assert.equal(lateHttpJoin.status, 409);
        assert.equal(lateHttpJoin.data.code, 'ROOM_NOT_WAITING');

        // End game -> D1 transitions to FINISHED
        gameController.endGame(code, 'completed');
        await runPromise;
        await new Promise((r) => setTimeout(r, 30));

        d1Room = await roomsService.getRoomByCode(code);
        assert.equal(d1Room.status, 'FINISHED');

        // Both players return to lobby -> status becomes WAITING again
        new Room(io, hostSocket).returnToLobby();
        new Room(io, guestSocket).returnToLobby();
        await new Promise((r) => setTimeout(r, 30));

        d1Room = await roomsService.getRoomByCode(code);
        assert.equal(d1Room.status, 'WAITING');
    });

    it('7. cleans up expired rooms and expired disconnect grace holds', async () => {
        const now = Date.now();
        const expired = await roomsService.createRoom({
            room_name: 'Old Abandoned Room',
            visibility: 'PUBLIC',
            host_id: 'ghost-host',
            expires_at: now - 1000,
        });
        const active = await roomsService.createRoom({
            room_name: 'Fresh Active Room',
            visibility: 'PUBLIC',
            host_id: 'live-host',
            expires_at: now + 600000,
        });

        await roomsService.markMemberDisconnected(active.room.room_code, 'live-host', -5000, now);

        const sweep = await roomsService.cleanupExpiredRooms(now);
        assert.equal(sweep.deletedRooms, 1);
        assert.equal(sweep.expiredMembersSwept, 1);

        const deletedLookup = await roomsService.getRoomByCode(expired.room.room_code, now);
        assert.equal(deletedLookup, null);

        const activeLookup = await roomsService.getRoomByCode(active.room.room_code, now);
        assert.ok(activeLookup);
        assert.equal(activeLookup.player_count, 0);
    });

    it('8. preserves room & host ownership across network disconnect and server restart via D1 hydration', async () => {
        const { io, createSocket } = createMockIo();
        const hostSocket = createSocket('sock-orig-host', 'sess-reconnect-host');
        const guestSocket = createSocket('sock-orig-guest', 'sess-reconnect-guest');

        await new Room(io, hostSocket).createPrivateRoom({
            name: 'Ari',
            avatar: 'owl',
            sessionId: 'sess-reconnect-host',
            settings: { rounds: 4, time: 75, maxPlayers: 5 },
        });
        const code = hostSocket._events.find((e) => e.event === 'newPrivateRoom').payload.gameID;

        await new Room(io, guestSocket).joinRoom({
            id: code,
            sessionId: 'sess-reconnect-guest',
            player: { name: 'Narin', avatar: 'panda' },
        });

        // Simulate abrupt network drop (holds grace seat in memory & D1)
        new Disconnect(io, hostSocket).onDisconnect({ immediate: false });
        await new Promise((r) => setTimeout(r, 30));

        let d1Room = await roomsService.getRoomByCode(code);
        assert.equal(d1Room.player_count, 2);

        // Simulate full server restart (in-memory global.games wiped!)
        global.games = {};
        io._sockets.clear();

        // Host reconnects on a brand new socket using preserved sessionId
        const reconnectedHostSocket = createSocket('sock-new-host', 'sess-reconnect-host');
        await new Room(io, reconnectedHostSocket).rejoinRoom({
            roomID: code,
            sessionId: 'sess-reconnect-host',
            player: { name: 'Ari', avatar: 'owl' },
        });

        const joinedLobby = reconnectedHostSocket._events.find((e) => e.event === 'joinedLobby');
        const rejoinedEvt = reconnectedHostSocket._events.find((e) => e.event === 'rejoinedRoom');
        assert.ok(joinedLobby);
        assert.equal(joinedLobby.payload.isOwner, true);
        assert.equal(joinedLobby.payload.settings.rounds, 4);
        assert.equal(joinedLobby.payload.settings.maxPlayers, 5);
        assert.ok(rejoinedEvt);
        assert.equal(rejoinedEvt.payload.restored, true);

        d1Room = await roomsService.getRoomByCode(code);
        assert.equal(d1Room.player_count, 2);
    });

    it('9. verifies Cloudflare Worker and GameRoomDO coordinate D1 room creation, search, concurrent joins, and scheduled cleanup', async () => {
        const [{ default: worker }, { GameRoomDO }] = await Promise.all([
            import('../cloudflare/worker.mjs'),
            import('../cloudflare/GameRoomDO.mjs'),
        ]);

        const sqliteD1 = getSharedD1Client();
        const doInstances = new Map();
        const env = {
            DB: sqliteD1,
            RECONNECT_GRACE_MS: '10000',
            GAME_ROOM: {
                idFromName(name) {
                    return name;
                },
                get(id) {
                    if (!doInstances.has(id)) {
                        const store = new Map();
                        const ctx = {
                            storage: {
                                async get(k) { return store.get(k); },
                                async put(k, v) { store.set(k, v); },
                                async deleteAll() { store.clear(); },
                                async setAlarm() {},
                            },
                            blockConcurrencyWhile(fn) { return fn(); },
                            acceptWebSocket() {},
                            getTags() { return []; },
                        };
                        doInstances.set(id, new GameRoomDO(ctx, env));
                    }
                    return doInstances.get(id);
                },
            },
        };

        const createRes = await worker.fetch(new Request('https://example.com/api/rooms', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                room_name: 'Edge Worker Room',
                visibility: 'PUBLIC',
                max_players: 2,
                host_id: 'edge-host-1',
            }),
        }), env);
        assert.equal(createRes.status, 201);
        const createdJson = await createRes.json();
        const code = createdJson.room.room_code;

        const listRes = await worker.fetch(new Request('https://example.com/api/rooms'), env);
        const listJson = await listRes.json();
        assert.equal(listJson.rooms.some((r) => r.room_code === code), true);

        const [j1, j2] = await Promise.all([
            worker.fetch(new Request(`https://example.com/api/rooms/${code}/join`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ playerId: 'edge-p2', name: 'Sara' }),
            }), env),
            worker.fetch(new Request(`https://example.com/api/rooms/${code}/join`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ playerId: 'edge-p3', name: 'Kawa' }),
            }), env),
        ]);
        assert.equal(j1.status === 200 || j2.status === 200, true);
        assert.equal(j1.status === 409 || j2.status === 409, true);

        await worker.scheduled({}, env);
        const stillLive = await worker.fetch(new Request(`https://example.com/api/rooms/${code}`), env);
        assert.equal(stillLive.status, 200);
    });

    it('10. streams live Socket.IO room discovery updates, deduplicates unchanged snapshots, and excludes non-waiting/private/full rooms', async () => {
        const { io, createSocket } = createMockIo();
        const watcher = createSocket('sock-watcher', 'sess-watcher');
        const hostSocket = createSocket('sock-pub-host', 'sess-pub-host');
        const guestSocket = createSocket('sock-pub-guest', 'sess-pub-guest');

        // Watcher subscribes to discovery
        await new Room(io, watcher).subscribeRoomDiscovery();
        const initialEvt = watcher._events.find((e) => e.event === 'publicRoomsList');
        assert.ok(initialEvt);
        assert.equal(initialEvt.payload.rooms.length, 0);

        // Host creates a 2-slot public room -> watcher immediately gets publicRoomsUpdated
        await new Room(io, hostSocket).createPublicRoom({
            name: 'Zara',
            avatar: 'fox',
            roomName: 'Zara Art Lounge',
            sessionId: 'sess-pub-host',
            settings: { maxPlayers: 2, rounds: 2, language: 'kurdish', difficulty: 'easy', autoStart: false },
        });
        await new Promise((r) => setTimeout(r, 25));

        const code = hostSocket._events.find((e) => e.event === 'newPrivateRoom').payload.gameID;
        let updates = watcher._events.filter((e) => e.event === 'publicRoomsUpdated');
        assert.equal(updates.length >= 1, true);
        let latest = updates[updates.length - 1].payload;
        assert.equal(latest.rooms.length, 1);
        assert.equal(latest.rooms[0].room_code, code);
        assert.equal(latest.rooms[0].room_name, 'Zara Art Lounge');
        assert.equal(latest.rooms[0].player_count, 1);
        assert.equal(latest.rooms[0].max_players, 2);
        assert.equal(latest.rooms[0].status, 'WAITING');

        // Unchanged broadcast must NOT emit redundant update
        const countBeforeDedup = watcher._events.filter((e) => e.event === 'publicRoomsUpdated').length;
        await Room.broadcastPublicRooms(io);
        const countAfterDedup = watcher._events.filter((e) => e.event === 'publicRoomsUpdated').length;
        assert.equal(countAfterDedup, countBeforeDedup);

        // Host toggles room to PRIVATE -> removed from discovery list
        new Room(io, hostSocket).updateSettings({ isPublic: false });
        await new Promise((r) => setTimeout(r, 25));
        updates = watcher._events.filter((e) => e.event === 'publicRoomsUpdated');
        latest = updates[updates.length - 1].payload;
        assert.equal(latest.rooms.length, 0);

        // Host switches back to PUBLIC -> reappears
        new Room(io, hostSocket).updateSettings({ isPublic: true });
        await new Promise((r) => setTimeout(r, 25));
        updates = watcher._events.filter((e) => e.event === 'publicRoomsUpdated');
        latest = updates[updates.length - 1].payload;
        assert.equal(latest.rooms.length, 1);

        // Guest joins -> room now has 2/2 players (full) -> excluded from discovery list!
        await new Room(io, guestSocket).joinRoom({
            id: code,
            sessionId: 'sess-pub-guest',
            player: { name: 'Roj', avatar: 'cat' },
        });
        await new Promise((r) => setTimeout(r, 25));
        updates = watcher._events.filter((e) => e.event === 'publicRoomsUpdated');
        latest = updates[updates.length - 1].payload;
        assert.equal(latest.rooms.length, 0);

        // Guest leaves in lobby -> room drops back to 1/2 and reappears immediately!
        new Disconnect(io, guestSocket).onDisconnect({ immediate: true });
        await new Promise((r) => setTimeout(r, 25));
        updates = watcher._events.filter((e) => e.event === 'publicRoomsUpdated');
        latest = updates[updates.length - 1].payload;
        assert.equal(latest.rooms.length, 1);
        assert.equal(latest.rooms[0].player_count, 1);

        // Unsubscribe stops further updates
        new Room(io, watcher).unsubscribeRoomDiscovery();
        assert.equal(watcher._joinedRooms.has('roomDiscovery'), false);
    });

    it('11. supports Socket.IO quickJoinRoom and HTTP POST /api/rooms/quick-join with friendly no-room handling', async () => {
        const { io, createSocket } = createMockIo();
        const seeker = createSocket('sock-quick-1', 'sess-quick-1');

        // 1) When no public waiting rooms exist -> quickJoinNoRooms + HTTP 404 NO_OPEN_ROOMS
        await new Room(io, seeker).quickJoinRoom({
            name: 'Dilan',
            avatar: 'panda',
            sessionId: 'sess-quick-1',
        });
        const noRoomsEvt = seeker._events.find((e) => e.event === 'quickJoinNoRooms');
        assert.ok(noRoomsEvt);
        assert.equal(noRoomsEvt.payload.openPublicRooms, 0);

        const httpNoRoom = await requestJson(baseUrl, 'POST', '/api/rooms/quick-join', {
            playerId: 'http-quick-0',
            name: 'Dilan',
        });
        assert.equal(httpNoRoom.status, 404);
        assert.equal(httpNoRoom.data.code, 'NO_OPEN_ROOMS');

        // 2) Host opens a Kurdish easy public room
        const host = createSocket('sock-qj-host', 'sess-qj-host');
        await new Room(io, host).createPublicRoom({
            name: 'Baban',
            avatar: 'owl',
            roomName: 'Baban Quick Lobby',
            sessionId: 'sess-qj-host',
            settings: { maxPlayers: 4, language: 'kurdish', difficulty: 'easy', autoStart: false },
        });
        const hostCode = host._events.find((e) => e.event === 'newPrivateRoom').payload.gameID;

        // Mismatched filter (english) must emit quickJoinNoRooms
        const seekerMiss = createSocket('sock-quick-miss', 'sess-quick-miss');
        await new Room(io, seekerMiss).quickJoinRoom({
            name: 'Tara',
            avatar: 'fox',
            sessionId: 'sess-quick-miss',
            language: 'english',
            difficulty: 'all',
        });
        assert.ok(seekerMiss._events.find((e) => e.event === 'quickJoinNoRooms'));

        // Matching filter joins immediately via quickJoinRoom
        await new Room(io, seeker).quickJoinRoom({
            name: 'Dilan',
            avatar: 'panda',
            sessionId: 'sess-quick-1',
            language: 'kurdish',
            difficulty: 'easy',
        });
        const matched = seeker._events.find((e) => e.event === 'publicMatchFound');
        assert.ok(matched);
        assert.equal(matched.payload.gameID, hostCode);
        assert.equal(matched.payload.quickJoin, true);

        const d1Room = await roomsService.getRoomByCode(hostCode);
        assert.equal(d1Room.player_count, 2);

        // HTTP quick-join also succeeds atomically and increments player_count to 3
        const httpJoin = await requestJson(baseUrl, 'POST', '/api/rooms/quick-join', {
            playerId: 'http-quick-2',
            name: 'Nadia',
            language: 'kurdish',
        });
        assert.equal(httpJoin.status, 200);
        assert.equal(httpJoin.data.ok, true);
        assert.equal(httpJoin.data.room.room_code, hostCode);
        assert.equal(httpJoin.data.room.player_count, 3);
    });

    it('12. streams DiscoveryHubDO live WebSocket updates and handles Worker quick-join on Cloudflare edge', async () => {
        const [{ default: worker }, { GameRoomDO }, { DiscoveryHubDO }] = await Promise.all([
            import('../cloudflare/worker.mjs'),
            import('../cloudflare/GameRoomDO.mjs'),
            import('../cloudflare/DiscoveryHubDO.mjs'),
        ]);

        const sqliteD1 = getSharedD1Client();
        const gameInstances = new Map();
        const hubInstances = new Map();

        function makeCtx() {
            const store = new Map();
            const sockets = new Map();
            return {
                storage: {
                    async get(k) { return store.get(k); },
                    async put(k, v) { store.set(k, v); },
                    async deleteAll() { store.clear(); },
                    async setAlarm() {},
                },
                blockConcurrencyWhile(fn) { return fn(); },
                acceptWebSocket(ws, tags = []) {
                    sockets.set(ws, tags);
                },
                getWebSockets(tag) {
                    const out = [];
                    sockets.forEach((tags, ws) => {
                        if (!tag || tags.includes(tag)) out.push(ws);
                    });
                    return out;
                },
                getTags(ws) {
                    return sockets.get(ws) || [];
                },
            };
        }

        const env = {
            DB: sqliteD1,
            RECONNECT_GRACE_MS: '10000',
            GAME_ROOM: {
                idFromName(name) { return `room:${name}`; },
                get(id) {
                    if (!gameInstances.has(id)) {
                        gameInstances.set(id, new GameRoomDO(makeCtx(), env));
                    }
                    return gameInstances.get(id);
                },
            },
            DISCOVERY_HUB: {
                idFromName(name) { return `hub:${name}`; },
                get(id) {
                    if (!hubInstances.has(id)) {
                        hubInstances.set(id, new DiscoveryHubDO(makeCtx(), env));
                    }
                    return hubInstances.get(id);
                },
            },
        };

        // Empty quick-join on Worker returns 404 NO_OPEN_ROOMS
        const emptyQuick = await worker.fetch(new Request('https://example.com/api/rooms/quick-join', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ playerId: 'cf-p0', name: 'Hana' }),
        }), env);
        assert.equal(emptyQuick.status, 404);
        const emptyJson = await emptyQuick.json();
        assert.equal(emptyJson.code, 'NO_OPEN_ROOMS');

        // Simulate a connected discovery subscriber inside DiscoveryHubDO
        const hub = env.DISCOVERY_HUB.get(env.DISCOVERY_HUB.idFromName('global'));
        const sentMessages = [];
        const mockSubscriberWs = {
            send(raw) { sentMessages.push(JSON.parse(raw)); },
            close() {},
        };
        hub.ctx.acceptWebSocket(mockSubscriberWs, ['discovery']);

        // Create a public room via Worker -> triggers GameRoomDO -> DiscoveryHubDO notify
        const createRes = await worker.fetch(new Request('https://example.com/api/rooms', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                room_name: 'Cloudflare Live Hub',
                visibility: 'PUBLIC',
                max_players: 3,
                host_id: 'cf-host-1',
                settings: { language: 'english', difficulty: 'medium' },
            }),
        }), env);
        assert.equal(createRes.status, 201);
        const code = (await createRes.json()).room.room_code;

        assert.equal(sentMessages.some((m) => m.type === 'publicRoomsUpdated' && m.rooms.some((r) => r.room_code === code && r.player_count === 1)), true);

        // Quick join via Worker matches the newly created room and pushes player_count = 2 update
        const qjRes = await worker.fetch(new Request('https://example.com/api/rooms/quick-join', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                playerId: 'cf-guest-1',
                name: 'Soran',
                language: 'english',
            }),
        }), env);
        assert.equal(qjRes.status, 200);
        const qjJson = await qjRes.json();
        assert.equal(qjJson.ok, true);
        assert.equal(qjJson.room.room_code, code);
        assert.equal(qjJson.room.player_count, 2);

        const latestPush = sentMessages[sentMessages.length - 1];
        assert.equal(latestPush.type, 'publicRoomsUpdated');
        assert.equal(latestPush.rooms[0].player_count, 2);

        // Duplicate identical /internal/notify must be skipped (zero redundant sends)
        const beforeCount = sentMessages.length;
        await hub.fetch(new Request('https://hub/internal/notify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason: 'duplicate_check' }),
        }));
        assert.equal(sentMessages.length, beforeCount);
    });

    it('13. falls back cleanly to local SQLite D1 when remote Cloudflare credentials are invalid or unauthorized', async () => {
        const prevAcc = process.env.CLOUDFLARE_ACCOUNT_ID;
        const prevDb = process.env.CLOUDFLARE_D1_DATABASE_ID;
        const prevTok = process.env.CLOUDFLARE_API_TOKEN;
        try {
            process.env.CLOUDFLARE_ACCOUNT_ID = 'not-a-valid-account-id';
            process.env.CLOUDFLARE_D1_DATABASE_ID = 'REPLACE_WITH_CLOUDFLARE_D1_DATABASE_ID';
            process.env.CLOUDFLARE_API_TOKEN = 'short';
            assert.equal(getRemoteD1Config(), null);

            process.env.CLOUDFLARE_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
            process.env.CLOUDFLARE_D1_DATABASE_ID = '11111111-2222-4333-8444-555555555555';
            process.env.CLOUDFLARE_API_TOKEN = 'valid_length_token_1234567890';
            assert.ok(getRemoteD1Config());
        } finally {
            if (prevAcc === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
            else process.env.CLOUDFLARE_ACCOUNT_ID = prevAcc;
            if (prevDb === undefined) delete process.env.CLOUDFLARE_D1_DATABASE_ID;
            else process.env.CLOUDFLARE_D1_DATABASE_ID = prevDb;
            if (prevTok === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
            else process.env.CLOUDFLARE_API_TOKEN = prevTok;
        }

        const { RemoteCloudflareD1Client } = require('../db/d1Client');
        const fallbackSqlitePath = path.join(os.tmpdir(), `wenakesh-fallback-test-${Date.now()}.sqlite`);
        let fetchCalls = 0;

        const remoteClient = new RemoteCloudflareD1Client(
            {
                accountId: '0123456789abcdef0123456789abcdef',
                databaseId: '11111111-2222-4333-8444-555555555555',
                apiToken: 'fake_unauthorized_token_123456',
            },
            {
                sqlitePath: fallbackSqlitePath,
                async fetchImpl() {
                    fetchCalls += 1;
                    return new Response(JSON.stringify({
                        success: false,
                        errors: [{ code: 10000, message: 'The given account is not valid or is not authorized to access this service' }],
                    }), {
                        status: 403,
                        headers: { 'Content-Type': 'application/json' },
                    });
                },
            },
        );

        try {
            const svc = createRoomsService(remoteClient);
            const initialList = await svc.listPublicWaitingRooms({ limit: 20 });
            assert.deepEqual(initialList, []);
            assert.equal(remoteClient.mode, 'local-sqlite-d1-fallback');
            assert.equal(fetchCalls, 1);

            const created = await svc.createRoom({
                room_name: 'Fallback Public Room',
                visibility: 'PUBLIC',
                max_players: 4,
                host_id: 'fb-host-1',
            });
            assert.equal(created.ok, true);
            const afterList = await svc.listPublicWaitingRooms({ limit: 20 });
            assert.equal(afterList.length, 1);
            assert.equal(afterList[0].room_code, created.room.room_code);
            // Subsequent queries must use local SQLite directly without hitting unauthorized remote endpoint again
            assert.equal(fetchCalls, 1);
        } finally {
            remoteClient.close();
            for (const suffix of ['', '-wal', '-shm']) {
                try {
                    fs.unlinkSync(`${fallbackSqlitePath}${suffix}`);
                } catch {
                    // ignore
                }
            }
        }
    });
});


