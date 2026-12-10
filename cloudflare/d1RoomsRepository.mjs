/**
 * Cloudflare D1 (SQLite) repository for WenaKesh multiplayer rooms.
 * All SQL statements are strictly parameterized via D1 prepare().bind().
 * Live game state & WebSockets remain inside GameRoomDO Durable Objects.
 */

export const VALID_STATUSES = ['WAITING', 'STARTING', 'PLAYING', 'FINISHED'];
export const VALID_VISIBILITIES = ['PUBLIC', 'PRIVATE'];
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 6;
export const DEFAULT_MAX_PLAYERS = 8;
export const DEFAULT_ROOM_TTL_MS = 30 * 60 * 1000;
export const FINISHED_ROOM_TTL_MS = 10 * 60 * 1000;

export function sanitizeRoomCode(raw) {
    if (typeof raw !== 'string') return '';
    const cleaned = raw.trim().toUpperCase();
    if (!/^[A-Z0-9]{4,12}$/.test(cleaned)) return '';
    return cleaned;
}

export function sanitizeRoomName(raw, fallback = 'WenaKesh Room') {
    if (typeof raw !== 'string') return fallback;
    const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 48);
    return cleaned || fallback;
}

export function sanitizeMemberKey(raw) {
    if (typeof raw !== 'string') return '';
    const cleaned = raw.trim();
    if (!/^[a-zA-Z0-9_:-]{4,80}$/.test(cleaned)) return '';
    return cleaned;
}

export function sanitizeDisplayName(raw) {
    if (typeof raw !== 'string') return '';
    return raw.trim().replace(/\s+/g, ' ').slice(0, 24);
}

export function normalizeVisibility(raw, fallback = 'PUBLIC') {
    if (typeof raw !== 'string') return fallback;
    const upper = raw.trim().toUpperCase();
    return VALID_VISIBILITIES.includes(upper) ? upper : null;
}

export function normalizeStatus(raw, fallback = 'WAITING') {
    if (typeof raw !== 'string') return fallback;
    const upper = raw.trim().toUpperCase();
    return VALID_STATUSES.includes(upper) ? upper : null;
}

export function clampMaxPlayers(raw, fallback = DEFAULT_MAX_PLAYERS) {
    if (raw === undefined || raw === null || raw === '') return fallback;
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 2 || num > 12) return null;
    return num;
}

export function generateId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomRoomCode() {
    const bytes = new Uint8Array(ROOM_CODE_LENGTH);
    crypto.getRandomValues(bytes);
    let out = '';
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        out += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
    }
    return out;
}

export async function generateUniqueRoomCode(db) {
    for (let attempt = 0; attempt < 25; attempt++) {
        const candidate = randomRoomCode();
        // eslint-disable-next-line no-await-in-loop
        const existing = await db.prepare(
            'SELECT room_code FROM rooms WHERE room_code = ? LIMIT 1',
        ).bind(candidate).first();
        if (!existing) return candidate;
    }
    throw new Error('Failed to generate unique room code');
}

export function parseSettingsJson(raw) {
    if (!raw || typeof raw !== 'string') return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return {};
        // Never leak customWords or internal flags publicly
        const { customWords, ...publicSettings } = parsed;
        return publicSettings;
    } catch {
        return {};
    }
}

/**
 * Sanitize room row for external REST API responses.
 * Intentionally omits host_id and any private player info.
 */
export function toPublicRoomDTO(row) {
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

function escapeLikePattern(term) {
    return term.replace(/[\\%_]/g, '\\$&');
}

export async function createRoom(db, input = {}) {
    const now = Number(input.now) || Date.now();
    const visibility = normalizeVisibility(input.visibility, 'PUBLIC');
    if (!visibility) {
        return { ok: false, status: 400, code: 'INVALID_VISIBILITY', error: 'visibility must be PUBLIC or PRIVATE' };
    }

    const maxPlayers = clampMaxPlayers(input.max_players ?? input.maxPlayers, DEFAULT_MAX_PLAYERS);
    if (maxPlayers === null) {
        return { ok: false, status: 400, code: 'INVALID_MAX_PLAYERS', error: 'max_players must be an integer between 2 and 12' };
    }

    const ttlMs = Math.max(60 * 1000, Math.min(24 * 60 * 60 * 1000, Number(input.ttlMs) || DEFAULT_ROOM_TTL_MS));
    const roomName = sanitizeRoomName(input.room_name ?? input.roomName);
    const hostId = sanitizeMemberKey(input.host_id ?? input.hostId) || `host_${generateId().slice(0, 16)}`;
    const hostName = sanitizeDisplayName(input.host_name ?? input.hostName ?? '');
    const includeHost = input.includeHost !== false;
    const initialCount = includeHost ? 1 : 0;
    const settingsObj = input.settings && typeof input.settings === 'object' ? input.settings : {};
    const settingsJson = JSON.stringify(settingsObj);
    const expiresAt = Number(input.expires_at) || (now + ttlMs);
    const requestedCode = input.room_code ? sanitizeRoomCode(input.room_code) : '';

    for (let attempt = 0; attempt < 10; attempt++) {
        const id = input.id && attempt === 0 ? String(input.id) : generateId();
        // eslint-disable-next-line no-await-in-loop
        const roomCode = requestedCode && attempt === 0 ? requestedCode : await generateUniqueRoomCode(db);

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

export async function listPublicWaitingRooms(db, filters = {}) {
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

    const result = await db.prepare(sql).bind(...params).all();
    const rows = Array.isArray(result && result.results) ? result.results : [];
    return rows.map(toPublicRoomDTO);
}

export async function getRawRoomByCode(db, rawCode, now = Date.now()) {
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

export async function getRoomByCode(db, rawCode, now = Date.now()) {
    const row = await getRawRoomByCode(db, rawCode, now);
    return toPublicRoomDTO(row);
}

export async function joinRoomAtomic(db, rawCode, input = {}) {
    const now = Number(input.now) || Date.now();
    const roomCode = sanitizeRoomCode(rawCode);
    if (!roomCode) {
        return { ok: false, status: 400, code: 'INVALID_ROOM_CODE', error: 'Invalid room code format' };
    }

    const memberKey = sanitizeMemberKey(input.memberKey ?? input.playerId ?? input.sessionId)
        || `plr_${generateId().slice(0, 16)}`;
    const displayName = sanitizeDisplayName(input.displayName ?? input.name ?? '');
    const ttlMs = Math.max(60 * 1000, Number(input.ttlMs) || DEFAULT_ROOM_TTL_MS);
    const nextExpiresAt = now + ttlMs;

    const room = await getRawRoomByCode(db, roomCode, now);
    if (!room) {
        return { ok: false, status: 404, code: 'ROOM_NOT_FOUND', error: 'Room not found or expired' };
    }

    // Check existing membership for duplicate-join guard or reconnect recovery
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

    if (room.status !== 'WAITING') {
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

    // Atomic slot reservation:
    // 1) Insert member optimistically (OR IGNORE guards duplicate parallel calls for same memberKey)
    const insertRes = await db.prepare(`
        INSERT OR IGNORE INTO room_members (
            room_id, member_key, display_name, role, disconnected, joined_at, last_seen_at, grace_expires_at
        ) VALUES (?, ?, ?, 'PLAYER', 0, ?, ?, NULL)
    `).bind(room.id, memberKey, displayName, now, now).run();

    const insertedChanges = Number(insertRes && insertRes.meta && insertRes.meta.changes) || 0;
    if (insertedChanges === 0) {
        // Concurrent request with the same memberKey won the insert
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

    // 2) Conditional atomic increment that strictly prevents exceeding max_players
    const updateRes = await db.prepare(`
        UPDATE rooms
        SET player_count = player_count + 1,
            updated_at = ?,
            expires_at = ?
        WHERE id = ?
          AND status = 'WAITING'
          AND player_count < max_players
          AND expires_at > ?
    `).bind(now, nextExpiresAt, room.id, now).run();

    const updatedChanges = Number(updateRes && updateRes.meta && updateRes.meta.changes) || 0;
    if (updatedChanges !== 1) {
        // Compensate immediately so orphan member rows never linger
        await db.prepare('DELETE FROM room_members WHERE room_id = ? AND member_key = ?')
            .bind(room.id, memberKey)
            .run();

        const current = await db.prepare('SELECT * FROM rooms WHERE id = ? LIMIT 1').bind(room.id).first();
        if (!current || Number(current.expires_at) <= now) {
            return { ok: false, status: 404, code: 'ROOM_NOT_FOUND', error: 'Room not found or expired' };
        }
        if (current.status !== 'WAITING') {
            return { ok: false, status: 409, code: 'ROOM_NOT_WAITING', error: 'Game has already started' };
        }
        return { ok: false, status: 409, code: 'ROOM_FULL', error: 'Room is full' };
    }

    const updatedRoom = await db.prepare('SELECT * FROM rooms WHERE id = ? LIMIT 1').bind(room.id).first();
    return {
        ok: true,
        status: 200,
        alreadyJoined: false,
        reconnected: false,
        memberKey,
        room: toPublicRoomDTO(updatedRoom),
    };
}

export async function leaveRoomAtomic(db, rawCode, input = {}) {
    const now = Number(input.now) || Date.now();
    const roomCode = sanitizeRoomCode(rawCode);
    if (!roomCode) {
        return { ok: false, status: 400, code: 'INVALID_ROOM_CODE', error: 'Invalid room code format' };
    }

    const memberKey = sanitizeMemberKey(input.memberKey ?? input.playerId ?? input.sessionId);
    if (!memberKey) {
        return { ok: false, status: 400, code: 'INVALID_MEMBER_ID', error: 'playerId or sessionId is required' };
    }

    const room = await getRawRoomByCode(db, roomCode, now);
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

    if (nextCount === 0 && (room.status === 'WAITING' || room.status === 'FINISHED')) {
        await db.prepare('DELETE FROM rooms WHERE id = ?').bind(room.id).run();
        return {
            ok: true,
            status: 200,
            removed: true,
            roomDeleted: true,
            room: null,
        };
    }

    const ttlMs = Math.max(60 * 1000, Number(input.ttlMs) || DEFAULT_ROOM_TTL_MS);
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
}

export async function updateRoomStatus(db, rawCode, nextStatus, opts = {}) {
    const now = Number(opts.now) || Date.now();
    const roomCode = sanitizeRoomCode(rawCode);
    const status = normalizeStatus(nextStatus, null);
    if (!roomCode || !status) return null;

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

    return getRoomByCode(db, roomCode, now);
}

export async function markMemberDisconnected(db, rawCode, memberKey, graceMs = 10000, now = Date.now()) {
    const roomCode = sanitizeRoomCode(rawCode);
    const cleanMember = sanitizeMemberKey(memberKey);
    if (!roomCode || !cleanMember) return false;

    const room = await getRawRoomByCode(db, roomCode, now);
    if (!room) return false;

    const res = await db.prepare(`
        UPDATE room_members
        SET disconnected = 1,
            grace_expires_at = ?,
            last_seen_at = ?
        WHERE room_id = ? AND member_key = ?
    `).bind(now + graceMs, now, room.id, cleanMember).run();

    return (Number(res && res.meta && res.meta.changes) || 0) > 0;
}

export async function cleanupExpiredRooms(db, now = Date.now()) {
    // 1) Sweep expired disconnect grace holds & reconcile affected room counts
    const expiredMembers = await db.prepare(`
        SELECT room_id, member_key FROM room_members
        WHERE disconnected = 1 AND grace_expires_at IS NOT NULL AND grace_expires_at <= ?
    `).bind(now).all();
    const expiredMemberRows = Array.isArray(expiredMembers && expiredMembers.results) ? expiredMembers.results : [];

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

    // 2) Delete expired rooms (CASCADE removes room_members)
    const delRooms = await db.prepare('DELETE FROM rooms WHERE expires_at <= ?').bind(now).run();
    const deletedExpired = Number(delRooms && delRooms.meta && delRooms.meta.changes) || 0;

    return {
        expiredMembersSwept: expiredMemberRows.length,
        deletedRooms: deletedExpired,
    };
}
