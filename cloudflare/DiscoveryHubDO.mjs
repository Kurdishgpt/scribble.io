import { listPublicWaitingRooms } from './d1RoomsRepository.mjs';

function buildRoomsSignature(rooms = []) {
    return rooms
        .map((r) => [
            r.room_code,
            r.room_name,
            r.player_count,
            r.max_players,
            r.status,
            r.settings && r.settings.language ? r.settings.language : '',
            r.settings && r.settings.difficulty ? r.settings.difficulty : '',
        ].join('|'))
        .join(';');
}

/**
 * Cloudflare Durable Object that pushes real-time public room discovery updates
 * over WebSockets while avoiding redundant broadcasts via snapshot diffing.
 */
export class DiscoveryHubDO {
    constructor(ctx, env) {
        this.ctx = ctx;
        this.env = env;
        this.sockets = new Set();
        this.lastSignature = null;
    }

    _getActiveSockets() {
        const merged = new Set(this.sockets);
        if (this.ctx && typeof this.ctx.getWebSockets === 'function') {
            try {
                for (const ws of this.ctx.getWebSockets()) {
                    merged.add(ws);
                }
            } catch {
                // ignore if mocked
            }
        }
        return merged;
    }

    _broadcast(payload) {
        const serialized = JSON.stringify(payload);
        const targets = this._getActiveSockets();
        for (const ws of targets) {
            try {
                ws.send(serialized);
            } catch {
                this.sockets.delete(ws);
            }
        }
    }

    async fetch(request) {
        const url = new URL(request.url);
        const path = url.pathname;

        if (request.headers.get('Upgrade') === 'websocket') {
            const pair = new WebSocketPair();
            const [client, server] = Object.values(pair);

            this.ctx.acceptWebSocket(server);
            this.sockets.add(server);

            const rooms = await listPublicWaitingRooms(this.env.DB, { limit: 50 });
            this.lastSignature = buildRoomsSignature(rooms);

            server.send(JSON.stringify({
                type: 'publicRoomsList',
                rooms,
                serverTime: Date.now(),
            }));

            return new Response(null, { status: 101, webSocket: client });
        }

        if (request.method === 'POST' && path === '/internal/notify') {
            let body = {};
            try {
                body = await request.json();
            } catch {
                body = {};
            }

            const rooms = await listPublicWaitingRooms(this.env.DB, { limit: 50 });
            const nextSig = buildRoomsSignature(rooms);
            const changed = nextSig !== this.lastSignature || Boolean(body.statusChange);
            this.lastSignature = nextSig;

            const activeCount = this._getActiveSockets().size;
            if (changed && activeCount > 0) {
                this._broadcast({
                    type: 'publicRoomsUpdated',
                    rooms,
                    statusChanges: body.statusChange ? [body.statusChange] : [],
                    serverTime: Date.now(),
                });
            }

            return Response.json({
                ok: true,
                broadcasted: Boolean(changed && activeCount > 0),
                subscribers: activeCount,
                count: rooms.length,
            });
        }

        if (request.method === 'GET' && path === '/internal/snapshot') {
            const rooms = await listPublicWaitingRooms(this.env.DB, { limit: 50 });
            return Response.json({ ok: true, rooms, subscribers: this._getActiveSockets().size });
        }

        return Response.json({ ok: false, error: 'Not found' }, { status: 404 });
    }

    async webSocketMessage(ws, rawMessage) {
        let msg;
        try {
            msg = JSON.parse(typeof rawMessage === 'string' ? rawMessage : new TextDecoder().decode(rawMessage));
        } catch {
            return;
        }
        if (msg && msg.type === 'refresh') {
            const rooms = await listPublicWaitingRooms(this.env.DB, { limit: 50 });
            ws.send(JSON.stringify({
                type: 'publicRoomsList',
                rooms,
                serverTime: Date.now(),
            }));
        }
    }

    async webSocketClose(ws) {
        this.sockets.delete(ws);
    }

    async webSocketError(ws) {
        this.sockets.delete(ws);
    }
}
