import {
    getRawRoomByCode,
    joinRoomAtomic,
    leaveRoomAtomic,
    updateRoomStatus,
    markMemberDisconnected,
    sanitizeRoomCode,
    sanitizeMemberKey,
    sanitizeDisplayName,
    toPublicRoomDTO,
} from './d1RoomsRepository.mjs';

const DEFAULT_RECONNECT_GRACE_MS = 10000;

/**
 * Cloudflare Durable Object responsible for authoritative live multiplayer state,
 * WebSocket connections, and concurrency-safe coordination with Cloudflare D1.
 */
export class GameRoomDO {
    constructor(ctx, env) {
        this.ctx = ctx;
        this.env = env;
        this.sockets = new Map(); // memberKey -> WebSocket
        this.graceHolders = new Map(); // memberKey -> { expiresAt, name }
        this.roomMeta = null;

        this.ctx.blockConcurrencyWhile(async () => {
            const saved = await this.ctx.storage.get('roomMeta');
            if (saved) {
                this.roomMeta = saved;
            }
            const grace = await this.ctx.storage.get('graceHolders');
            if (Array.isArray(grace)) {
                this.graceHolders = new Map(grace);
            }
        });
    }

    async _ensureHydrated(roomCode) {
        if (this.roomMeta && this.roomMeta.room_code === roomCode) {
            return this.roomMeta;
        }
        const row = await getRawRoomByCode(this.env.DB, roomCode, Date.now());
        if (!row) return null;
        this.roomMeta = {
            id: row.id,
            room_code: row.room_code,
            room_name: row.room_name,
            host_id: row.host_id,
            max_players: Number(row.max_players),
            status: row.status,
            visibility: row.visibility,
        };
        await this.ctx.storage.put('roomMeta', this.roomMeta);
        return this.roomMeta;
    }

    async _persistGrace() {
        await this.ctx.storage.put('graceHolders', Array.from(this.graceHolders.entries()));
    }

    _broadcast(payload, excludeMemberKey = null) {
        const serialized = JSON.stringify(payload);
        for (const [memberKey, ws] of this.sockets.entries()) {
            if (excludeMemberKey && memberKey === excludeMemberKey) continue;
            try {
                ws.send(serialized);
            } catch {
                this.sockets.delete(memberKey);
            }
        }
    }

    async _notifyDiscoveryHub(statusChange = null) {
        if (!this.env || !this.env.DISCOVERY_HUB) return;
        try {
            const id = this.env.DISCOVERY_HUB.idFromName('global');
            const stub = this.env.DISCOVERY_HUB.get(id);
            await stub.fetch(new Request('https://discovery.internal/internal/notify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ statusChange }),
            }));
        } catch {
            // Never block room gameplay if discovery notification fails
        }
    }

    async fetch(request) {
        const url = new URL(request.url);
        const path = url.pathname;

        // 1) WebSocket upgrade for live multiplayer gameplay
        if (request.headers.get('Upgrade') === 'websocket') {
            return this._handleWebSocketUpgrade(request, url);
        }

        // 2) Internal serialized RPCs invoked by Worker HTTP router
        if (request.method === 'POST' && path === '/internal/init') {
            const body = await request.json();
            this.roomMeta = {
                id: body.id,
                room_code: body.room_code,
                room_name: body.room_name,
                host_id: body.host_id,
                max_players: Number(body.max_players),
                status: body.status || 'WAITING',
                visibility: body.visibility || 'PUBLIC',
            };
            await this.ctx.storage.put('roomMeta', this.roomMeta);
            if (this.roomMeta.visibility === 'PUBLIC') {
                await this._notifyDiscoveryHub();
            }
            return Response.json({ ok: true });
        }

        if (request.method === 'POST' && path === '/internal/join') {
            const body = await request.json();
            const roomCode = sanitizeRoomCode(body.roomCode);
            const result = await this.ctx.blockConcurrencyWhile(async () => {
                await this._ensureHydrated(roomCode);
                const joinRes = await joinRoomAtomic(this.env.DB, roomCode, body);
                if (joinRes.ok && joinRes.room) {
                    if (!this.roomMeta) {
                        const row = await getRawRoomByCode(this.env.DB, roomCode, Date.now());
                        if (row) this.roomMeta = row;
                    } else {
                        this.roomMeta.status = joinRes.room.status;
                    }
                    this.graceHolders.delete(joinRes.memberKey);
                    await this._persistGrace();
                    this._broadcast({
                        type: 'playerJoined',
                        roomCode,
                        playerCount: joinRes.room.player_count,
                        maxPlayers: joinRes.room.max_players,
                    });
                    if (joinRes.room.visibility === 'PUBLIC') {
                        await this._notifyDiscoveryHub();
                    }
                }
                return joinRes;
            });
            return Response.json(result, { status: result.status || 200 });
        }

        if (request.method === 'POST' && path === '/internal/leave') {
            const body = await request.json();
            const roomCode = sanitizeRoomCode(body.roomCode);
            const memberKey = sanitizeMemberKey(body.memberKey || body.playerId || body.sessionId);

            const result = await this.ctx.blockConcurrencyWhile(async () => {
                const wasPublic = this.roomMeta && this.roomMeta.visibility === 'PUBLIC';
                this.graceHolders.delete(memberKey);
                await this._persistGrace();

                const existingWs = this.sockets.get(memberKey);
                if (existingWs) {
                    this.sockets.delete(memberKey);
                    try {
                        existingWs.close(1000, 'Left room');
                    } catch {
                        // ignore
                    }
                }

                const leaveRes = await leaveRoomAtomic(this.env.DB, roomCode, { memberKey });
                if (leaveRes.roomDeleted) {
                    this.roomMeta = null;
                    await this.ctx.storage.deleteAll();
                    if (wasPublic) {
                        await this._notifyDiscoveryHub({ room_code: roomCode, status: 'FINISHED', removed: true });
                    }
                } else if (leaveRes.ok && leaveRes.room) {
                    const row = await getRawRoomByCode(this.env.DB, roomCode, Date.now());
                    if (row) {
                        this.roomMeta = row;
                        await this.ctx.storage.put('roomMeta', this.roomMeta);
                    }
                    this._broadcast({
                        type: 'playerLeft',
                        roomCode,
                        playerCount: leaveRes.room.player_count,
                    });
                    if (leaveRes.room.visibility === 'PUBLIC') {
                        await this._notifyDiscoveryHub();
                    }
                }
                return leaveRes;
            });
            return Response.json(result, { status: result.status || 200 });
        }

        if (request.method === 'POST' && path === '/internal/status') {
            const body = await request.json();
            const roomCode = sanitizeRoomCode(body.roomCode);
            const updated = await this.ctx.blockConcurrencyWhile(async () => {
                const room = await updateRoomStatus(this.env.DB, roomCode, body.status);
                if (room && this.roomMeta) {
                    this.roomMeta.status = room.status;
                    await this.ctx.storage.put('roomMeta', this.roomMeta);
                    this._broadcast({
                        type: 'roomStatusChanged',
                        roomCode,
                        status: room.status,
                    });
                    if (room.visibility === 'PUBLIC') {
                        await this._notifyDiscoveryHub({
                            room_code: roomCode,
                            status: room.status,
                            removed: room.status !== 'WAITING',
                        });
                    }
                }
                return room;
            });
            if (!updated) {
                return Response.json({ ok: false, error: 'Room not found or invalid status' }, { status: 404 });
            }
            return Response.json({ ok: true, room: updated });
        }

        if (request.method === 'GET' && path === '/internal/state') {
            const roomCode = sanitizeRoomCode(url.searchParams.get('roomCode') || '');
            const row = roomCode ? await getRawRoomByCode(this.env.DB, roomCode, Date.now()) : null;
            return Response.json({
                ok: Boolean(row),
                room: toPublicRoomDTO(row),
                connectedSockets: this.sockets.size,
            });
        }

        return Response.json({ ok: false, error: 'Not found' }, { status: 404 });
    }

    async _handleWebSocketUpgrade(request, url) {
        const roomCode = sanitizeRoomCode(url.searchParams.get('roomCode') || '');
        const memberKey = sanitizeMemberKey(
            url.searchParams.get('sessionId') || url.searchParams.get('playerId') || '',
        );
        const displayName = sanitizeDisplayName(url.searchParams.get('name') || 'Player');

        if (!roomCode || !memberKey) {
            return Response.json({ ok: false, error: 'Missing roomCode or sessionId' }, { status: 400 });
        }

        const joinRes = await this.ctx.blockConcurrencyWhile(async () => {
            await this._ensureHydrated(roomCode);
            return joinRoomAtomic(this.env.DB, roomCode, {
                memberKey,
                displayName,
            });
        });

        if (!joinRes.ok) {
            return Response.json(joinRes, { status: joinRes.status || 409 });
        }

        const pair = new WebSocketPair();
        const [client, server] = Object.values(pair);

        this.ctx.acceptWebSocket(server, [roomCode, memberKey]);
        this.sockets.set(memberKey, server);
        this.graceHolders.delete(memberKey);
        await this._persistGrace();

        server.send(JSON.stringify({
            type: joinRes.reconnected ? 'rejoinedRoom' : 'joinedRoom',
            room: joinRes.room,
        }));

        this._broadcast({
            type: 'playerPresence',
            roomCode,
            playerCount: joinRes.room.player_count,
        }, memberKey);
        if (joinRes.room && joinRes.room.visibility === 'PUBLIC') {
            await this._notifyDiscoveryHub();
        }

        return new Response(null, { status: 101, webSocket: client });
    }

    async webSocketMessage(ws, rawMessage) {
        const tags = this.ctx.getTags(ws);
        const roomCode = tags[0] || '';
        const memberKey = tags[1] || '';

        let msg;
        try {
            msg = JSON.parse(typeof rawMessage === 'string' ? rawMessage : new TextDecoder().decode(rawMessage));
        } catch {
            return;
        }
        if (!msg || typeof msg.type !== 'string') return;

        // Live gameplay events remain inside Durable Object memory + WebSockets (never stored in D1)
        if (msg.type === 'drawing' || msg.type === 'clearCanvas' || msg.type === 'chat') {
            this._broadcast(msg, msg.type === 'drawing' ? memberKey : null);
            return;
        }

        if (msg.type === 'startGame' && this.roomMeta && this.roomMeta.host_id === memberKey) {
            await updateRoomStatus(this.env.DB, roomCode, 'STARTING');
            await updateRoomStatus(this.env.DB, roomCode, 'PLAYING');
            this.roomMeta.status = 'PLAYING';
            await this.ctx.storage.put('roomMeta', this.roomMeta);
            this._broadcast({ type: 'gameStarted', roomCode, status: 'PLAYING' });
            if (this.roomMeta.visibility === 'PUBLIC') {
                await this._notifyDiscoveryHub({ room_code: roomCode, status: 'PLAYING', removed: true });
            }
            return;
        }

        if (msg.type === 'endGame' && this.roomMeta && this.roomMeta.host_id === memberKey) {
            await updateRoomStatus(this.env.DB, roomCode, 'FINISHED');
            this.roomMeta.status = 'FINISHED';
            await this.ctx.storage.put('roomMeta', this.roomMeta);
            this._broadcast({ type: 'gameFinished', roomCode, status: 'FINISHED' });
            if (this.roomMeta.visibility === 'PUBLIC') {
                await this._notifyDiscoveryHub({ room_code: roomCode, status: 'FINISHED', removed: true });
            }
        }
    }

    async webSocketClose(ws) {
        const tags = this.ctx.getTags(ws);
        const roomCode = tags[0] || '';
        const memberKey = tags[1] || '';
        if (!roomCode || !memberKey) return;

        this.sockets.delete(memberKey);

        const graceMs = Math.max(1000, Number(this.env.RECONNECT_GRACE_MS) || DEFAULT_RECONNECT_GRACE_MS);
        const expiresAt = Date.now() + graceMs;
        this.graceHolders.set(memberKey, { roomCode, expiresAt });
        await this._persistGrace();
        await markMemberDisconnected(this.env.DB, roomCode, memberKey, graceMs, Date.now());
        await this.ctx.storage.setAlarm(expiresAt);
    }

    async alarm() {
        const now = Date.now();
        let nextAlarm = null;

        for (const [memberKey, holder] of this.graceHolders.entries()) {
            if (this.sockets.has(memberKey)) {
                this.graceHolders.delete(memberKey);
                continue;
            }
            if (holder.expiresAt <= now) {
                this.graceHolders.delete(memberKey);
                // eslint-disable-next-line no-await-in-loop
                const res = await leaveRoomAtomic(this.env.DB, holder.roomCode, { memberKey, now });
                if (res && res.room) {
                    this._broadcast({
                        type: 'playerLeft',
                        roomCode: holder.roomCode,
                        playerCount: res.room.player_count,
                    });
                    if (res.room.visibility === 'PUBLIC') {
                        // eslint-disable-next-line no-await-in-loop
                        await this._notifyDiscoveryHub();
                    }
                } else if (res && res.roomDeleted) {
                    // eslint-disable-next-line no-await-in-loop
                    await this._notifyDiscoveryHub({ room_code: holder.roomCode, status: 'FINISHED', removed: true });
                }
            } else if (!nextAlarm || holder.expiresAt < nextAlarm) {
                nextAlarm = holder.expiresAt;
            }
        }

        await this._persistGrace();
        if (nextAlarm) {
            await this.ctx.storage.setAlarm(nextAlarm);
        }
    }
}
