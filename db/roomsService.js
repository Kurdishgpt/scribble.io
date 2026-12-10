const crypto = require('crypto');
const { getSharedD1Client } = require('./d1Client');

const VALID_STATUSES = ['WAITING', 'STARTING', 'PLAYING', 'FINISHED'];
const VALID_VISIBILITIES = ['PUBLIC', 'PRIVATE'];
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 6;
const DEFAULT_MAX_PLAYERS = 8;
const DEFAULT_ROOM_TTL_MS = 30 * 60 * 1000;
const FINISHED_ROOM_TTL_MS = 10 * 60 * 1000;

function sanitizeRoomCode(raw) {
    if (typeof raw !== 'string') return '';
    const cleaned = raw.trim().toUpperCase();
    if (!/^[A-Z0-9]{4,12}$/.test(cleaned)) return '';
    return cleaned;
}

function sanitizeRoomName(raw, fallback = 'WenaKesh Room') {
    if (typeof raw !== 'string') return fallback;
    const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 48);
    return cleaned || fallback;
}

function sanitizeMemberKey(raw) {
    if (typeof raw !== 'string') return '';
    const cleaned = raw.trim();
    if (!/^[a-zA-Z0-9_:-]{4,80}$/.test(cleaned)) return '';
    return cleaned;
}

function sanitizeDisplayName(raw) {
    if (typeof raw !== 'string') return '';
    return raw.trim().replace(/\s+/g, ' ').slice(0, 24);
}

function normalizeVisibility(raw, fallback = 'PUBLIC') {
    if (raw === undefined || raw === null || raw === '') return fallback;
    if (typeof raw !== 'string') return null;
    const upper = raw.trim().toUpperCase();
    return VALID_VISIBILITIES.includes(upper) ? upper : null;
}

function normalizeStatus(raw, fallback = 'WAITING') {
    if (raw === undefined || raw === null || raw === '') return fallback;
    if (typeof raw !== 'string') return null;
    const upper = raw.trim().toUpperCase();
    return VALID_STATUSES.includes(upper) ? upper : null;
}

function clampMaxPlayers(raw, fallback = DEFAULT_MAX_PLAYERS) {
    if (raw === undefined || raw === null || raw === '') return fallback;
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 2 || num > 12) return null;
    return num;
}

function randomRoomCode() {
    const bytes = crypto.randomBytes(ROOM_CODE_LENGTH);
    let out = '';
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        out += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
    }
    return out;
}

function parseSettingsJson(raw) {
    if (!raw || typeof raw !== 'string') return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return {};
        const { customWords, ...publicSettings } = parsed;
        return publicSettings;
    } catch {
        return {};
    }
}

function escapeLikePattern(term) {
    return term.replace(/[\\%_]/g, '\\$&');
}

function toPublicRoomDTO(row) {
    if (!row) return null;
    const playerCount = Number(row.player_count) || 0;
    const maxPlayers = Number(row.max_players) || DEFAULT_MAX_PLAYERS;
    return {
        id: row.id,
        room_code: row.room_code,
        room_name: row.room_name,
        player_count: playerCount,
        max_players: maxPlayers,
        is_full: playerCount >= maxPlayers,
        status: row.status,
        visibility: row.visibility,
        settings: parseSettingsJson(row.settings_json),
        created_at: new Date(Number(row.created_at)).toISOString(),
        updated_at: new Date(Number(row.updated_at)).toISOString(),
        expires_at: new Date(Number(row.expires_at)).toISOString(),
    };
}

function mapGamePhaseToD1Status(game) {
    if (!game) return 'FINISHED';
    if (game.startingLock) return 'STARTING';
    if (game.phase === 'lobby') return 'WAITING';
    if (game.phase === 'ended') return 'FINISHED';
    return 'PLAYING';
}

function buildSettingsFromGame(game) {
    return {
        rounds: game.rounds,
        time: Math.round((Number(game.time) || 80000) / 1000),
        maxPlayers: game.maxPlayers,
        minPlayers: game.minPlayers,
        autoStart: Boolean(game.autoStart),
        difficulty: game.difficulty || 'all',
        isPublic: Boolean(game.isPublic),
        language: game.language || 'kurdish',
        categories: Array.isArray(game.categories) ? game.categories : ['all'],
        hints: Number(game.hints) || 0,
        wordCount: Number(game.wordCount) || 0,
        probability: Number(game.probability) || 0,
    };
}

function createRoomsService(db = getSharedD1Client()) {
    async function generateUniqueRoomCode(inMemoryGames = null) {
        for (let attempt = 0; attempt < 30; attempt++) {
            const candidate = randomRoomCode();
            if (inMemoryGames && inMemoryGames[candidate]) continue;
            // eslint-disable-next-line no-await-in-loop
            const existing = await db.prepare(
                'SELECT room_code FROM rooms WHERE room_code = ? LIMIT 1',
            ).bind(candidate).first();
            if (!existing) return candidate;
        }
        throw new Error('Failed to generate unique room code');
    }

    async function getRawRoomByCode(rawCode, now = Date.now()) {
        const roomCode = sanitizeRoomCode(rawCode);
        if (!roomCode) return null;

        const row = await db.prepare('SELECT * FROM rooms WHERE room_code = ? LIMIT 1').bind(roomCode).first();
        if (!row) return null;

        if (Number(row.expires_at) <= now) {
            await db.prepare('DELETE FROM rooms WHERE id = ? AND expires_at <= ?').bind(row.id, now).run();
            return null;
        }
        return row;
    }

    async function getRoomByCode(rawCode, now = Date.now()) {
        const row = await getRawRoomByCode(rawCode, now);
        return toPublicRoomDTO(row);
    }

    async function getRoomMembers(roomId) {
        if (!roomId) return [];
        const res = await db.prepare(
            'SELECT room_id, member_key, display_name, role, disconnected, joined_at, last_seen_at, grace_expires_at FROM room_members WHERE room_id = ? ORDER BY joined_at ASC',
        ).bind(roomId).all();
        return Array.isArray(res && res.results) ? res.results : [];
    }

    async function createRoom(input = {}) {
        const now = Number(input.now) || Date.now();
        const visibility = normalizeVisibility(input.visibility, 'PUBLIC');
        if (!visibility) {
            return { ok: false, status: 400, code: 'INVALID_VISIBILITY', error: 'visibility must be PUBLIC or PRIVATE' };
        }

        const maxPlayers = clampMaxPlayers(input.max_players ?? input.maxPlayers, DEFAULT_MAX_PLAYERS);
        if (maxPlayers === null) {
            return { ok: false, status: 400, code: 'INVALID_MAX_PLAYERS', error: 'max_players must be an integer between 2 and 12' };
        }

        const ttlMs = Math.max(1000, Math.min(24 * 60 * 60 * 1000, Number(input.ttlMs) || DEFAULT_ROOM_TTL_MS));
        const roomName = sanitizeRoomName(input.room_name ?? input.roomName);
        const hostId = sanitizeMemberKey(input.host_id ?? input.hostId ?? input.sessionId)
            || `host_${crypto.randomBytes(8).toString('hex')}`;
        const hostName = sanitizeDisplayName(input.host_name ?? input.hostName ?? '');
        const includeHost = input.includeHost !== false;
        const initialCount = includeHost ? 1 : 0;
        const settingsObj = input.settings && typeof input.settings === 'object' ? { ...input.settings } : {};
        delete settingsObj.customWords;
        const settingsJson = JSON.stringify(settingsObj);
        const expiresAt = Number(input.expires_at) || (now + ttlMs);
        const requestedCode = input.room_code ? sanitizeRoomCode(input.room_code) : '';

        for (let attempt = 0; attempt < 10; attempt++) {
            const id = input.id && attempt === 0 ? String(input.id) : crypto.randomUUID();
            // eslint-disable-next-line no-await-in-loop
            const roomCode = requestedCode && attempt === 0 ? requestedCode : await generateUniqueRoomCode();

            try {
                const insertRoom = db.prepare(`
                    INSERT INTO rooms (
                        id, room_code, room_name, host_id, player_count, max_players,
                        status, visibility, settings_json, created_at, updated_at, expires_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 'WAITING', ?, ?, ?, ?, ?)
                `).bind(
                    id,
                    roomCode,
                    roomName,
                    hostId,
                    initialCount,
                    maxPlayers,
                    visibility,
                    settingsJson,
                    now,
                    now,
                    expiresAt,
                );

                if (includeHost) {
                    const insertHost = db.prepare(`
                        INSERT INTO room_members (
                            room_id, member_key, display_name, role, disconnected, joined_at, last_seen_at, grace_expires_at
                        ) VALUES (?, ?, ?, 'HOST', 0, ?, ?, NULL)
                    `).bind(id, hostId, hostName, now, now);
                    // eslint-disable-next-line no-await-in-loop
                    await db.batch([insertRoom, insertHost]);
                } else {
                    // eslint-disable-next-line no-await-in-loop
                    await insertRoom.run();
                }

                // eslint-disable-next-line no-await-in-loop
                const created = await db.prepare('SELECT * FROM rooms WHERE id = ? LIMIT 1').bind(id).first();
                return {
                    ok: true,
                    status: 201,
                    room: toPublicRoomDTO(created),
                    rawRoom: created,
                    hostId,
                };
            } catch (err) {
                const msg = String(err && err.message ? err.message : err);
                if (!msg.includes('UNIQUE') || requestedCode) {
                    throw err;
                }
            }
        }

        return { ok: false, status: 500, code: 'ROOM_CREATE_FAILED', error: 'Unable to allocate unique room code' };
    }

    async function listPublicWaitingRooms(filters = {}) {
        const now = Number(filters.now) || Date.now();
        const limit = Math.max(1, Math.min(100, Number(filters.limit) || 50));
        const search = typeof filters.q === 'string' ? filters.q.trim() : '';

        let sql = `
            SELECT id, room_code, room_name, player_count, max_players, status, visibility,
                   settings_json, created_at, updated_at, expires_at
            FROM rooms
            WHERE status = 'WAITING'
              AND visibility = 'PUBLIC'
              AND player_count < max_players
              AND expires_at > ?
        `;
        const params = [now];

        if (search) {
            const pattern = `%${escapeLikePattern(search)}%`;
            sql += " AND (room_name LIKE ? ESCAPE '\\' OR room_code LIKE ? ESCAPE '\\')";
            params.push(pattern, pattern.toUpperCase());
        }

        sql += ' ORDER BY player_count DESC, created_at DESC LIMIT ?';
        params.push(limit);

        const res = await db.prepare(sql).bind(...params).all();
        const rows = Array.isArray(res && res.results) ? res.results : [];
        return rows.map(toPublicRoomDTO);
    }

    async function joinRoomAtomic(rawCode, input = {}) {
        const roomCode = sanitizeRoomCode(rawCode);
        if (!roomCode) {
            return { ok: false, status: 400, code: 'INVALID_ROOM_CODE', error: 'Invalid room code format' };
        }

        return db.withRoomLock(roomCode, async () => {
            const now = Number(input.now) || Date.now();
            const memberKey = sanitizeMemberKey(input.memberKey ?? input.playerId ?? input.sessionId)
                || `plr_${crypto.randomBytes(8).toString('hex')}`;
            const displayName = sanitizeDisplayName(input.displayName ?? input.name ?? '');
            const ttlMs = Math.max(1000, Number(input.ttlMs) || DEFAULT_ROOM_TTL_MS);
            const nextExpiresAt = now + ttlMs;
            const allowActiveJoin = Boolean(input.allowActiveJoin);

            const room = await getRawRoomByCode(roomCode, now);
            if (!room) {
                return { ok: false, status: 404, code: 'ROOM_NOT_FOUND', error: 'Room not found or expired' };
            }

            const existingMember = await db.prepare(
                'SELECT * FROM room_members WHERE room_id = ? AND member_key = ? LIMIT 1',
            ).bind(room.id, memberKey).first();

            if (existingMember) {
                const wasDisconnected = Number(existingMember.disconnected) === 1;
                await db.prepare(`
                    UPDATE room_members
                    SET disconnected = 0,
                        grace_expires_at = NULL,
                        last_seen_at = ?,
                        display_name = CASE WHEN ? != '' THEN ? ELSE display_name END
                    WHERE room_id = ? AND member_key = ?
                `).bind(now, displayName, displayName, room.id, memberKey).run();

                await db.prepare('UPDATE rooms SET updated_at = ?, expires_at = ? WHERE id = ?')
                    .bind(now, nextExpiresAt, room.id)
                    .run();

                const refreshed = await db.prepare('SELECT * FROM rooms WHERE id = ? LIMIT 1').bind(room.id).first();
                return {
                    ok: true,
                    status: 200,
                    alreadyJoined: !wasDisconnected,
                    reconnected: wasDisconnected,
                    memberKey,
                    room: toPublicRoomDTO(refreshed),
                };
            }

            const statusAllowed = room.status === 'WAITING'
                || (allowActiveJoin && (room.status === 'PLAYING' || room.status === 'STARTING' || room.status === 'FINISHED'));
            if (!statusAllowed) {
                return {
                    ok: false,
                    status: 409,
                    code: 'ROOM_NOT_WAITING',
                    error: `Room is currently ${room.status} and not accepting new players`,
                };
            }

            if (Number(room.player_count) >= Number(room.max_players)) {
                return {
                    ok: false,
                    status: 409,
                    code: 'ROOM_FULL',
                    error: 'Room is full',
                };
            }

            const insertRes = await db.prepare(`
                INSERT OR IGNORE INTO room_members (
                    room_id, member_key, display_name, role, disconnected, joined_at, last_seen_at, grace_expires_at
                ) VALUES (?, ?, ?, 'PLAYER', 0, ?, ?, NULL)
            `).bind(room.id, memberKey, displayName, now, now).run();

            const insertedChanges = Number(insertRes && insertRes.meta && insertRes.meta.changes) || 0;
            if (insertedChanges === 0) {
                const refreshed = await db.prepare('SELECT * FROM rooms WHERE id = ? LIMIT 1').bind(room.id).first();
                return {
                    ok: true,
                    status: 200,
                    alreadyJoined: true,
                    reconnected: false,
                    memberKey,
                    room: toPublicRoomDTO(refreshed),
                };
            }

            const statusClause = allowActiveJoin
                ? "status IN ('WAITING', 'STARTING', 'PLAYING', 'FINISHED')"
                : "status = 'WAITING'";
            const updateRes = await db.prepare(`
                UPDATE rooms
                SET player_count = player_count + 1,
                    updated_at = ?,
                    expires_at = ?
                WHERE id = ?
                  AND ${statusClause}
                  AND player_count < max_players
                  AND expires_at > ?
            `).bind(now, nextExpiresAt, room.id, now).run();

            const updatedChanges = Number(updateRes && updateRes.meta && updateRes.meta.changes) || 0;
            if (updatedChanges !== 1) {
                await db.prepare('DELETE FROM room_members WHERE room_id = ? AND member_key = ?')
                    .bind(room.id, memberKey)
                    .run();

                const current = await db.prepare('SELECT * FROM rooms WHERE id = ? LIMIT 1').bind(room.id).first();
                if (!current || Number(current.expires_at) <= now) {
                    return { ok: false, status: 404, code: 'ROOM_NOT_FOUND', error: 'Room not found or expired' };
                }
                if (current.status !== 'WAITING' && !allowActiveJoin) {
                    return { ok: false, status: 409, code: 'ROOM_NOT_WAITING', error: 'Game has already started' };
                }
                return { ok: false, status: 409, code: 'ROOM_FULL', error: 'Room is full' };
            }

            const updated = await db.prepare('SELECT * FROM rooms WHERE id = ? LIMIT 1').bind(room.id).first();
            return {
                ok: true,
                status: 200,
                alreadyJoined: false,
                reconnected: false,
                memberKey,
                room: toPublicRoomDTO(updated),
            };
        });
    }

    async function leaveRoomAtomic(rawCode, input = {}) {
        const roomCode = sanitizeRoomCode(rawCode);
        if (!roomCode) {
            return { ok: false, status: 400, code: 'INVALID_ROOM_CODE', error: 'Invalid room code format' };
        }

        const memberKey = sanitizeMemberKey(input.memberKey ?? input.playerId ?? input.sessionId);
        if (!memberKey) {
            return { ok: false, status: 400, code: 'INVALID_MEMBER_ID', error: 'playerId or sessionId is required' };
        }

        return db.withRoomLock(roomCode, async () => {
            const now = Number(input.now) || Date.now();
            const room = await getRawRoomByCode(roomCode, now);
            if (!room) {
                return { ok: false, status: 404, code: 'ROOM_NOT_FOUND', error: 'Room not found or expired' };
            }

            const delRes = await db.prepare('DELETE FROM room_members WHERE room_id = ? AND member_key = ?')
                .bind(room.id, memberKey)
                .run();

            const deletedCount = Number(delRes && delRes.meta && delRes.meta.changes) || 0;
            if (deletedCount === 0) {
                return {
                    ok: true,
                    status: 200,
                    removed: false,
                    roomDeleted: false,
                    room: toPublicRoomDTO(room),
                };
            }

            const countRow = await db.prepare('SELECT COUNT(*) AS cnt FROM room_members WHERE room_id = ?')
                .bind(room.id)
                .first();
            const nextCount = Math.max(0, Number(countRow && countRow.cnt) || 0);

            let nextHostId = room.host_id;
            if (nextCount > 0 && room.host_id === memberKey) {
                const nextMember = await db.prepare(
                    'SELECT member_key FROM room_members WHERE room_id = ? ORDER BY joined_at ASC LIMIT 1',
                ).bind(room.id).first();
                if (nextMember && nextMember.member_key) {
                    nextHostId = nextMember.member_key;
                    await db.prepare("UPDATE room_members SET role = 'HOST' WHERE room_id = ? AND member_key = ?")
                        .bind(room.id, nextHostId)
                        .run();
                }
            }

            if (nextCount === 0 && (room.status === 'WAITING' || room.status === 'FINISHED' || input.deleteWhenEmpty)) {
                await db.prepare('DELETE FROM rooms WHERE id = ?').bind(room.id).run();
                return {
                    ok: true,
                    status: 200,
                    removed: true,
                    roomDeleted: true,
                    room: null,
                };
            }

            const ttlMs = Math.max(1000, Number(input.ttlMs) || DEFAULT_ROOM_TTL_MS);
            await db.prepare(`
                UPDATE rooms
                SET player_count = ?,
                    host_id = ?,
                    updated_at = ?,
                    expires_at = ?
                WHERE id = ?
            `).bind(nextCount, nextHostId, now, now + ttlMs, room.id).run();

            const updated = await db.prepare('SELECT * FROM rooms WHERE id = ? LIMIT 1').bind(room.id).first();
            return {
                ok: true,
                status: 200,
                removed: true,
                roomDeleted: false,
                room: toPublicRoomDTO(updated),
            };
        });
    }

    async function updateRoomStatus(rawCode, nextStatus, opts = {}) {
        const roomCode = sanitizeRoomCode(rawCode);
        const status = normalizeStatus(nextStatus, null);
        if (!roomCode || !status) return null;

        return db.withRoomLock(roomCode, async () => {
            const now = Number(opts.now) || Date.now();
            const ttlMs = status === 'FINISHED'
                ? (Number(opts.ttlMs) || FINISHED_ROOM_TTL_MS)
                : (Number(opts.ttlMs) || DEFAULT_ROOM_TTL_MS);

            await db.prepare(`
                UPDATE rooms
                SET status = ?,
                    updated_at = ?,
                    expires_at = ?
                WHERE room_code = ?
            `).bind(status, now, now + ttlMs, roomCode).run();

            return getRoomByCode(roomCode, now);
        });
    }

    async function markMemberDisconnected(rawCode, rawMemberKey, graceMs = 10000, now = Date.now()) {
        const roomCode = sanitizeRoomCode(rawCode);
        const memberKey = sanitizeMemberKey(rawMemberKey);
        if (!roomCode || !memberKey) return false;

        return db.withRoomLock(roomCode, async () => {
            const room = await getRawRoomByCode(roomCode, now);
            if (!room) return false;

            const res = await db.prepare(`
                UPDATE room_members
                SET disconnected = 1,
                    grace_expires_at = ?,
                    last_seen_at = ?
                WHERE room_id = ? AND member_key = ?
            `).bind(now + graceMs, now, room.id, memberKey).run();

            return (Number(res && res.meta && res.meta.changes) || 0) > 0;
        });
    }

    async function upsertLiveRoom(game, options = {}) {
        if (!game || !game.id) return null;
        const roomCode = sanitizeRoomCode(game.id);
        if (!roomCode) return null;

        return db.withRoomLock(roomCode, async () => {
            const now = Number(options.now) || Date.now();
            const ttlMs = Number(options.ttlMs) || DEFAULT_ROOM_TTL_MS;
            const status = options.status || mapGamePhaseToD1Status(game);
            const visibility = game.isPublic ? 'PUBLIC' : 'PRIVATE';
            const maxPlayers = clampMaxPlayers(game.maxPlayers, DEFAULT_MAX_PLAYERS) || DEFAULT_MAX_PLAYERS;
            const settingsJson = JSON.stringify(buildSettingsFromGame(game));

            const ownerPlayer = game.ownerId ? game.players.get(game.ownerId) : null;
            const resolvedHost = sanitizeMemberKey(
                game.ownerSessionId
                || (ownerPlayer && ownerPlayer.sessionId)
                || game.ownerId
                || options.hostId
                || '',
            ) || `host_${crypto.randomBytes(6).toString('hex')}`;

            const members = [];
            game.players.forEach((p, pid) => {
                const key = sanitizeMemberKey(p.sessionId || pid);
                if (!key) return;
                members.push({
                    memberKey: key,
                    displayName: sanitizeDisplayName(p.name || ''),
                    role: pid === game.ownerId || key === resolvedHost ? 'HOST' : 'PLAYER',
                    disconnected: p.disconnected ? 1 : 0,
                    joinedAt: Number(p.joinedAt) || now,
                });
            });

            const existing = await db.prepare('SELECT id, room_name, created_at FROM rooms WHERE room_code = ? LIMIT 1')
                .bind(roomCode)
                .first();

            const roomId = (existing && existing.id) || game.dbRoomId || crypto.randomUUID();
            game.dbRoomId = roomId;
            const roomName = sanitizeRoomName(
                options.roomName || (existing && existing.room_name) || (ownerPlayer && ownerPlayer.name ? `${ownerPlayer.name}'s Room` : `Room ${roomCode}`),
            );
            const createdAt = (existing && Number(existing.created_at)) || Number(game.createdAt) || now;
            const expiresAt = now + (status === 'FINISHED' ? FINISHED_ROOM_TTL_MS : ttlMs);
            const playerCount = Math.min(maxPlayers, members.length || Number(game.players.size) || 0);

            if (!existing) {
                await db.prepare(`
                    INSERT INTO rooms (
                        id, room_code, room_name, host_id, player_count, max_players,
                        status, visibility, settings_json, created_at, updated_at, expires_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `).bind(
                    roomId,
                    roomCode,
                    roomName,
                    resolvedHost,
                    playerCount,
                    maxPlayers,
                    status,
                    visibility,
                    settingsJson,
                    createdAt,
                    now,
                    expiresAt,
                ).run();
            } else {
                await db.prepare(`
                    UPDATE rooms
                    SET host_id = ?,
                        player_count = ?,
                        max_players = ?,
                        status = ?,
                        visibility = ?,
                        settings_json = ?,
                        updated_at = ?,
                        expires_at = ?
                    WHERE id = ?
                `).bind(
                    resolvedHost,
                    playerCount,
                    maxPlayers,
                    status,
                    visibility,
                    settingsJson,
                    now,
                    expiresAt,
                    roomId,
                ).run();
            }

            if (options.syncMembers !== false) {
                const stmts = [
                    db.prepare('DELETE FROM room_members WHERE room_id = ?').bind(roomId),
                    ...members.map((m) => db.prepare(`
                        INSERT OR REPLACE INTO room_members (
                            room_id, member_key, display_name, role, disconnected, joined_at, last_seen_at, grace_expires_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    `).bind(
                        roomId,
                        m.memberKey,
                        m.displayName,
                        m.role,
                        m.disconnected,
                        m.joinedAt,
                        now,
                        m.disconnected ? now + 10000 : null,
                    )),
                ];
                await db.batch(stmts);
            }

            const row = await db.prepare('SELECT * FROM rooms WHERE id = ? LIMIT 1').bind(roomId).first();
            return toPublicRoomDTO(row);
        });
    }

    async function deleteRoomByCode(rawCode) {
        const roomCode = sanitizeRoomCode(rawCode);
        if (!roomCode) return false;
        return db.withRoomLock(roomCode, async () => {
            const res = await db.prepare('DELETE FROM rooms WHERE room_code = ?').bind(roomCode).run();
            return (Number(res && res.meta && res.meta.changes) || 0) > 0;
        });
    }

    async function cleanupExpiredRooms(now = Date.now()) {
        const expiredMembers = await db.prepare(`
            SELECT room_id, member_key FROM room_members
            WHERE disconnected = 1 AND grace_expires_at IS NOT NULL AND grace_expires_at <= ?
        `).bind(now).all();
        const expiredMemberRows = Array.isArray(expiredMembers && expiredMembers.results)
            ? expiredMembers.results
            : [];

        if (expiredMemberRows.length > 0) {
            await db.prepare(`
                DELETE FROM room_members
                WHERE disconnected = 1 AND grace_expires_at IS NOT NULL AND grace_expires_at <= ?
            `).bind(now).run();

            const touchedRoomIds = Array.from(new Set(expiredMemberRows.map((r) => r.room_id)));
            for (const roomId of touchedRoomIds) {
                // eslint-disable-next-line no-await-in-loop
                await db.prepare(`
                    UPDATE rooms
                    SET player_count = (SELECT COUNT(*) FROM room_members WHERE room_id = ?),
                        updated_at = ?
                    WHERE id = ?
                `).bind(roomId, now, roomId).run();
            }
        }

        const delRooms = await db.prepare('DELETE FROM rooms WHERE expires_at <= ?').bind(now).run();
        const deletedRooms = Number(delRooms && delRooms.meta && delRooms.meta.changes) || 0;

        return {
            expiredMembersSwept: expiredMemberRows.length,
            deletedRooms,
        };
    }

    return {
        db,
        generateUniqueRoomCode,
        getRawRoomByCode,
        getRoomByCode,
        getRoomMembers,
        createRoom,
        listPublicWaitingRooms,
        joinRoomAtomic,
        leaveRoomAtomic,
        updateRoomStatus,
        markMemberDisconnected,
        upsertLiveRoom,
        deleteRoomByCode,
        cleanupExpiredRooms,
        toPublicRoomDTO,
        parseSettingsJson,
        sanitizeRoomCode,
        sanitizeMemberKey,
        mapGamePhaseToD1Status,
    };
}

let sharedService = null;

function getSharedRoomsService() {
    if (!sharedService) {
        sharedService = createRoomsService(getSharedD1Client());
    }
    return sharedService;
}

module.exports = {
    createRoomsService,
    getSharedRoomsService,
    VALID_STATUSES,
    VALID_VISIBILITIES,
    DEFAULT_MAX_PLAYERS,
    DEFAULT_ROOM_TTL_MS,
    FINISHED_ROOM_TTL_MS,
    sanitizeRoomCode,
    sanitizeRoomName,
    sanitizeMemberKey,
    sanitizeDisplayName,
    normalizeVisibility,
    normalizeStatus,
    clampMaxPlayers,
    toPublicRoomDTO,
    parseSettingsJson,
    mapGamePhaseToD1Status,
};
