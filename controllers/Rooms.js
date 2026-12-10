/* global games */
const crypto = require('crypto');
const {
    DEFAULT_ROUNDS,
    DEFAULT_DRAW_TIME_SEC,
    WORD_PICK_TIME_SEC,
    TURN_END_TIME_SEC,
    sanitizePlayerName,
    sanitizeAvatar,
    getTopThree,
    normalizeAnswerLanguage,
} = require('../scoring');
const { formatScoreboard, recalculateDrawerScore, clearRoomTimers, clearReconnectTimers } = require('./helpers');
const { sanitizeCategories, areCategoryListsEqual } = require('./wordCategories');
const { getSharedRoomsService } = require('../db/roomsService');

function syncRoomToD1(game, options = {}) {
    return getSharedRoomsService().upsertLiveRoom(game, options).catch((err) => {
        console.error('[D1 syncRoomToD1]', err);
        return null;
    });
}

const VALID_DIFFICULTIES = ['all', 'easy', 'medium', 'hard'];
const VALID_MATCH_LANGUAGES = ['any', 'kurdish', 'english'];
const DEFAULT_MAX_PLAYERS = 8;
const DEFAULT_MIN_PLAYERS = 2;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 6;
const SEARCH_TIMEOUT_MS = 60 * 1000;
const PUBLIC_AUTOSTART_SEC = 5;
const ROOM_IDLE_TTL_MS = 30 * 60 * 1000;
const JANITOR_INTERVAL_MS = 60 * 1000;

let janitorTimer = null;

function clampNumber(val, min, max, fallback) {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, num));
}

function sanitizeDifficulty(val) {
    if (typeof val !== 'string') return 'all';
    const lower = val.trim().toLowerCase();
    return VALID_DIFFICULTIES.includes(lower) ? lower : 'all';
}

function sanitizeMatchLanguage(val) {
    if (typeof val !== 'string') return 'any';
    const lower = val.trim().toLowerCase();
    return VALID_MATCH_LANGUAGES.includes(lower) ? lower : 'any';
}

function sanitizeSessionId(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(trimmed)) return '';
    return trimmed;
}

function sanitizeRoomName(raw, fallback = '') {
    if (typeof raw !== 'string') return fallback;
    const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 48);
    return cleaned || fallback;
}

function generateUniqueRoomCode() {
    for (let attempt = 0; attempt < 30; attempt++) {
        const bytes = crypto.randomBytes(ROOM_CODE_LENGTH);
        let code = '';
        for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
            code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
        }
        if (!games[code]) return code;
    }
    return crypto.randomBytes(4).toString('hex').toUpperCase();
}

async function generateUniqueRoomCodeAsync() {
    try {
        return await getSharedRoomsService().generateUniqueRoomCode(games);
    } catch {
        return generateUniqueRoomCode();
    }
}

function resolveRoomByCode(rawCode) {
    if (typeof rawCode !== 'string') return { roomID: '', game: null };
    const trimmed = rawCode.trim();
    if (!trimmed) return { roomID: '', game: null };
    if (games[trimmed]) return { roomID: trimmed, game: games[trimmed] };
    const upper = trimmed.toUpperCase();
    if (games[upper]) return { roomID: upper, game: games[upper] };
    return { roomID: upper, game: null };
}

function getQueue() {
    if (!Array.isArray(global.publicQueue)) global.publicQueue = [];
    return global.publicQueue;
}

function clearEntryTimeout(entry) {
    if (entry && entry.timeoutId) {
        clearTimeout(entry.timeoutId);
        entry.timeoutId = null;
    }
}

function removeFromQueue(socketId) {
    const queue = getQueue();
    let removed = false;
    global.publicQueue = queue.filter((entry) => {
        if (entry.socketId === socketId) {
            clearEntryTimeout(entry);
            removed = true;
            return false;
        }
        return true;
    });
    return removed;
}

function pruneQueue(io) {
    const queue = getQueue();
    const now = Date.now();
    global.publicQueue = queue.filter((entry) => {
        const s = io.of('/').sockets.get(entry.socketId);
        const valid = Boolean(s && !s.roomID && (!entry.expiresAt || entry.expiresAt > now));
        if (!valid) clearEntryTimeout(entry);
        return valid;
    });
    return global.publicQueue;
}

function countOpenPublicRooms(prefs = null) {
    return Object.keys(games).reduce((acc, id) => {
        const g = games[id];
        if (!g || !g.isPublic || g.phase !== 'lobby' || g.started) return acc;
        if (g.players.size < 1 || g.players.size >= g.maxPlayers) return acc;
        if (prefs) {
            if (prefs.language && prefs.language !== 'any' && g.language !== prefs.language) return acc;
            if (prefs.difficulty && prefs.difficulty !== 'all' && g.difficulty !== prefs.difficulty) return acc;
        }
        return acc + 1;
    }, 0);
}

function notifyQueueCounts(io) {
    const queue = pruneQueue(io);
    const totalOpen = countOpenPublicRooms();
    queue.forEach((entry) => {
        io.to(entry.socketId).emit('publicMatchWaiting', {
            waitingCount: queue.length,
            openPublicRooms: totalOpen,
            matchingRooms: countOpenPublicRooms(entry.filters),
            startedAt: entry.startedAt,
            expiresAt: entry.expiresAt,
            timeoutSec: Math.round(SEARCH_TIMEOUT_MS / 1000),
            filters: entry.filters,
        });
    });
}

function resolveRoomDisplayName(game) {
    if (!game) return 'WenaKesh Room';
    if (game.roomName) return game.roomName;
    const owner = game.ownerId ? game.players.get(game.ownerId) : null;
    if (owner && owner.name) return `${owner.name}'s Room`;
    const first = game.players.values().next().value;
    if (first && first.name) return `${first.name}'s Room`;
    return `Room ${game.id}`;
}

function toDiscoveryRoomDTO(game) {
    if (!game || !game.isPublic) return null;
    const { mapGamePhaseToD1Status } = getSharedRoomsService();
    const status = mapGamePhaseToD1Status(game);
    const maxPlayers = Number(game.maxPlayers) || DEFAULT_MAX_PLAYERS;
    const playerCount = game.players instanceof Map ? game.players.size : 0;
    return {
        id: game.dbRoomId || game.id,
        room_code: game.id,
        room_name: resolveRoomDisplayName(game),
        player_count: playerCount,
        max_players: maxPlayers,
        is_full: playerCount >= maxPlayers,
        status,
        visibility: 'PUBLIC',
        settings: buildPublicSettings(game, false),
        created_at: new Date(Number(game.createdAt) || Date.now()).toISOString(),
        updated_at: new Date(Number(game.lastActivityAt) || Date.now()).toISOString(),
    };
}

function matchesDiscoveryFilters(roomDto, filters = {}) {
    if (!roomDto) return false;
    const search = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : '';
    if (search) {
        const nameMatch = (roomDto.room_name || '').toLowerCase().includes(search);
        const codeMatch = (roomDto.room_code || '').toLowerCase().includes(search);
        if (!nameMatch && !codeMatch) return false;
    }
    const wantLang = sanitizeMatchLanguage(filters.language);
    const wantDiff = sanitizeDifficulty(filters.difficulty);
    const roomLang = roomDto.settings && roomDto.settings.language ? roomDto.settings.language : 'kurdish';
    const roomDiff = roomDto.settings && roomDto.settings.difficulty ? roomDto.settings.difficulty : 'all';
    if (wantLang !== 'any' && roomLang !== wantLang) return false;
    if (wantDiff !== 'all' && roomDiff !== wantDiff) return false;
    return true;
}

function buildLivePublicWaitingRooms(filters = {}) {
    const list = [];
    Object.keys(games).forEach((id) => {
        const g = games[id];
        if (!g || g.isPublic !== true) return;
        if (g.phase !== 'lobby' || g.started || g.startingLock) return;
        const maxPlayers = Number(g.maxPlayers) || DEFAULT_MAX_PLAYERS;
        if (g.players.size < 1 || g.players.size >= maxPlayers) return;
        const dto = toDiscoveryRoomDTO(g);
        if (dto && matchesDiscoveryFilters(dto, filters)) {
            list.push(dto);
        }
    });

    list.sort((a, b) => {
        if (b.player_count !== a.player_count) return b.player_count - a.player_count;
        return Date.parse(b.created_at) - Date.parse(a.created_at);
    });
    return list;
}

async function listDiscoverablePublicRooms(filters = {}) {
    const liveRooms = buildLivePublicWaitingRooms(filters);
    const byCode = new Map();
    liveRooms.forEach((r) => byCode.set(r.room_code, r));

    try {
        const dbRooms = await getSharedRoomsService().listPublicWaitingRooms({
            q: filters.q,
            limit: filters.limit || 50,
        });
        dbRooms.forEach((row) => {
            if (!row || !row.room_code) return;
            // If room is active in memory, memory is authoritative (even if it started/filled/changed visibility)
            if (games[row.room_code]) return;
            if (!byCode.has(row.room_code) && matchesDiscoveryFilters(row, filters)) {
                byCode.set(row.room_code, row);
            }
        });
    } catch (err) {
        console.error('[Discovery listDiscoverablePublicRooms]', err);
    }

    const merged = Array.from(byCode.values());
    merged.sort((a, b) => {
        if (b.player_count !== a.player_count) return b.player_count - a.player_count;
        return Date.parse(b.created_at) - Date.parse(a.created_at);
    });
    const limit = Math.max(1, Math.min(100, Number(filters.limit) || 50));
    return merged.slice(0, limit);
}

function buildDiscoverySnapshotSignature(rooms = []) {
    return rooms
        .map((r) => [
            r.room_code,
            r.room_name,
            r.player_count,
            r.max_players,
            r.status,
            r.settings && r.settings.language ? r.settings.language : '',
            r.settings && r.settings.difficulty ? r.settings.difficulty : '',
            r.settings && r.settings.rounds ? r.settings.rounds : '',
        ].join('|'))
        .join(';');
}

function getDiscoverySubscriberCount(io) {
    try {
        const ns = io && typeof io.of === 'function' ? io.of('/') : null;
        if (ns && ns.adapter && ns.adapter.rooms instanceof Map) {
            const set = ns.adapter.rooms.get('roomDiscovery');
            return set ? set.size : 0;
        }
    } catch {
        // mock io fallback
    }
    return -1; // unknown (e.g. unit test mock io)
}

async function broadcastPublicRooms(io, options = {}) {
    if (!io || typeof io.to !== 'function') return [];
    const rooms = await listDiscoverablePublicRooms({ limit: 50 });
    const nextSig = buildDiscoverySnapshotSignature(rooms);

    const prevByCode = io._discoveryByCode instanceof Map ? io._discoveryByCode : new Map();
    const nextByCode = new Map();
    rooms.forEach((r) => nextByCode.set(r.room_code, r));

    const statusChanges = [];
    prevByCode.forEach((prevRoom, code) => {
        if (!nextByCode.has(code)) {
            const liveGame = games[code];
            if (liveGame && liveGame.isPublic) {
                const { mapGamePhaseToD1Status } = getSharedRoomsService();
                const status = mapGamePhaseToD1Status(liveGame);
                statusChanges.push({
                    room_code: code,
                    room_name: prevRoom.room_name,
                    player_count: liveGame.players.size,
                    max_players: liveGame.maxPlayers || prevRoom.max_players,
                    is_full: liveGame.players.size >= (liveGame.maxPlayers || prevRoom.max_players),
                    status,
                    removed: true,
                });
            } else {
                statusChanges.push({
                    room_code: code,
                    room_name: prevRoom.room_name,
                    status: 'FINISHED',
                    removed: true,
                });
            }
        }
    });

    const sigChanged = io._lastDiscoverySig !== nextSig || Boolean(options.force);
    io._lastDiscoverySig = nextSig;
    io._discoveryByCode = nextByCode;

    if (!sigChanged && statusChanges.length === 0) {
        return rooms;
    }

    const subscriberCount = getDiscoverySubscriberCount(io);
    if (subscriberCount === 0) {
        return rooms;
    }

    io.to('roomDiscovery').emit('publicRoomsUpdated', {
        rooms,
        statusChanges,
        serverTime: Date.now(),
    });
    return rooms;
}

function buildLobbyPlayerList(game) {
    const inLobbySet = game.inLobbyPlayers instanceof Set ? game.inLobbyPlayers : null;
    return game.turnOrder
        .map((pid) => game.players.get(pid))
        .filter(Boolean)
        .map((p) => ({
            id: p.id,
            name: p.name,
            avatar: p.avatar,
            score: Number(p.score) || 0,
            isOwner: p.id === game.ownerId,
            inLobby: game.phase === 'lobby' || !inLobbySet || inLobbySet.has(p.id),
        }));
}

function buildPublicSettings(game, includeOwnerSecrets = false) {
    const payload = {
        rounds: game.rounds,
        time: Math.round(game.time / 1000),
        maxPlayers: game.maxPlayers,
        minPlayers: game.minPlayers,
        autoStart: Boolean(game.autoStart),
        difficulty: game.difficulty,
        isPublic: Boolean(game.isPublic),
        language: game.language,
        categories: sanitizeCategories(game.categories),
        hints: game.hints,
        wordCount: game.wordCount,
        probability: game.probability,
    };
    if (includeOwnerSecrets) {
        payload.customWords = Array.isArray(game.customWords) ? game.customWords.slice() : [];
    }
    return payload;
}

function buildLastWinner(game) {
    const snap = game && game.lastEndSnapshot;
    if (!snap || !Array.isArray(snap.standings) || snap.standings.length === 0) return null;
    if (snap.reason === 'notEnoughPlayers') return null;
    const top = snap.standings[0];
    return {
        id: top.id,
        name: top.name,
        avatar: top.avatar,
        score: Number(top.score) || 0,
    };
}

function buildEndGamePlayersPayload(game, roomID) {
    const inLobbySet = game.inLobbyPlayers instanceof Set ? game.inLobbyPlayers : new Set();
    const connectedIds = Array.from(game.players.keys());
    const inLobbyIds = connectedIds.filter((pid) => game.phase === 'lobby' || inLobbySet.has(pid));
    const snap = game.lastEndSnapshot;
    const standings = snap && Array.isArray(snap.standings) ? snap.standings : formatScoreboard(game);
    const topThree = snap && Array.isArray(snap.topThree) ? snap.topThree : getTopThree(standings);
    return {
        roomID: roomID || game.id,
        ownerId: game.ownerId,
        playerCount: game.players.size,
        canPlayAgain: game.players.size >= 2,
        connectedIds,
        inLobbyIds,
        inLobbyCount: inLobbyIds.length,
        standings,
        topThree,
        reason: (snap && snap.reason) || game.lastEndReason || 'completed',
    };
}

function emitActiveGameSync(targetSocket, roomID, game) {
    const scoreboard = formatScoreboard(game);
    const drawerRecord = game.drawer ? game.players.get(game.drawer) : null;
    const timeLeft = Math.max(0, Math.ceil((game.turnEndsAt - Date.now()) / 1000));

    // Never send the secret word to a syncing player while the turn is active!
    targetSocket.emit('syncGameState', {
        roomID,
        phase: game.phase,
        language: normalizeAnswerLanguage(game.language),
        round: { current: game.currentRound, total: game.rounds },
        drawer: drawerRecord ? { id: drawerRecord.id, name: drawerRecord.name } : null,
        maskedWord: game.phase === 'drawing' ? game.maskedWord : '',
        timeLeft,
        totalTime: game.phase === 'choosing'
            ? Math.round(game.pickTime / 1000)
            : Math.round(game.time / 1000),
        players: scoreboard,
        strokes: game.phase === 'drawing' ? game.strokes : [],
        roundEndData: game.phase === 'roundEnd' ? game.lastRoundEnd : null,
    });
    return scoreboard;
}

function doesRoomMatchPrefs(game, prefs = {}) {
    // CRITICAL: Private rooms can NEVER appear in public matchmaking
    if (!game || game.isPublic !== true) return false;
    // CRITICAL: Only join rooms still waiting in lobby (not yet started)
    if (game.phase !== 'lobby' || game.started) return false;
    // CRITICAL: Must have at least one active player and an available slot
    if (game.players.size < 1 || game.players.size >= game.maxPlayers) return false;

    const wantLang = sanitizeMatchLanguage(prefs.language);
    const wantDiff = sanitizeDifficulty(prefs.difficulty);

    if (wantLang !== 'any' && game.language !== wantLang) return false;
    if (wantDiff !== 'all' && game.difficulty !== wantDiff) return false;
    return true;
}

function arePrefsCompatible(a = {}, b = {}) {
    const langA = sanitizeMatchLanguage(a.language);
    const langB = sanitizeMatchLanguage(b.language);
    const diffA = sanitizeDifficulty(a.difficulty);
    const diffB = sanitizeDifficulty(b.difficulty);

    const langOk = langA === 'any' || langB === 'any' || langA === langB;
    const diffOk = diffA === 'all' || diffB === 'all' || diffA === diffB;
    return langOk && diffOk;
}

function resolveSharedSettings(a = {}, b = {}) {
    const langA = sanitizeMatchLanguage(a.language);
    const langB = sanitizeMatchLanguage(b.language);
    const diffA = sanitizeDifficulty(a.difficulty);
    const diffB = sanitizeDifficulty(b.difficulty);

    let language = 'kurdish';
    if (langA !== 'any') language = langA;
    else if (langB !== 'any') language = langB;

    let difficulty = 'all';
    if (diffA !== 'all') difficulty = diffA;
    else if (diffB !== 'all') difficulty = diffB;

    return { language, difficulty };
}

function migrateDisconnectedPlayer(game, targetSocket, sessionId, playerInfo = {}) {
    if (!game || !(game.disconnectedSessions instanceof Map) || !sessionId) return null;
    const entry = game.disconnectedSessions.get(sessionId);
    if (!entry) return null;

    if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
    }
    game.disconnectedSessions.delete(sessionId);

    const oldId = entry.oldSocketId;
    const newId = targetSocket.id;
    const saved = game.players.get(oldId) || entry.player;
    if (!saved) return null;

    const restored = {
        ...saved,
        id: newId,
        sessionId,
        name: playerInfo.name || saved.name,
        avatar: playerInfo.avatar || saved.avatar,
        disconnected: false,
    };

    if (oldId !== newId) {
        game.players.delete(oldId);
    }
    game.players.set(newId, restored);

    if (oldId !== newId) {
        game.turnOrder = game.turnOrder.map((pid) => (pid === oldId ? newId : pid));
        if (!game.turnOrder.includes(newId)) game.turnOrder.push(newId);

        if (game.ownerId === oldId) game.ownerId = newId;
        if (game.drawer === oldId) game.drawer = newId;
        if (game.firstGuesserId === oldId) game.firstGuesserId = newId;

        if (game.drawnThisRound instanceof Set && game.drawnThisRound.has(oldId)) {
            game.drawnThisRound.delete(oldId);
            game.drawnThisRound.add(newId);
        }
        if (game.guessedPlayers instanceof Set && game.guessedPlayers.has(oldId)) {
            game.guessedPlayers.delete(oldId);
            game.guessedPlayers.add(newId);
        }
        if (game.inLobbyPlayers instanceof Set && game.inLobbyPlayers.has(oldId)) {
            game.inLobbyPlayers.delete(oldId);
            game.inLobbyPlayers.add(newId);
        }
    }

    game.lastActivityAt = Date.now();
    targetSocket.sessionId = sessionId;
    targetSocket.player = { id: newId, name: restored.name, avatar: restored.avatar };
    targetSocket.roomID = game.id;
    targetSocket.join(game.id);
    return restored;
}

/**
 * Atomic synchronous room slot reservation.
 * Prevents two sockets from ever taking the same final slot or creating duplicate membership.
 */
function claimRoomSlot(game, targetSocket, playerInfo) {
    if (!game || !targetSocket) return { ok: false, reason: 'invalid' };
    if (targetSocket.roomID && targetSocket.roomID !== game.id && games[targetSocket.roomID]) {
        return { ok: false, reason: 'alreadyInAnotherRoom' };
    }
    if (game.players.has(targetSocket.id)) {
        return { ok: true, alreadyMember: true };
    }

    const sessionId = sanitizeSessionId(playerInfo.sessionId || targetSocket.sessionId);
    if (sessionId && game.disconnectedSessions instanceof Map && game.disconnectedSessions.has(sessionId)) {
        const restored = migrateDisconnectedPlayer(game, targetSocket, sessionId, playerInfo);
        if (restored) {
            return { ok: true, alreadyMember: true, reconnected: true };
        }
    }

    const max = game.maxPlayers || DEFAULT_MAX_PLAYERS;
    if (game.players.size >= max) {
        return { ok: false, reason: 'roomFull', maxPlayers: max };
    }

    const guesserKey = sessionId ? `sid:${sessionId}` : '';
    const isActiveTurn = game.phase === 'drawing' || game.phase === 'roundEnd';
    const alreadyCreditedThisTurn = Boolean(
        guesserKey
        && isActiveTurn
        && game.creditedGuessers instanceof Set
        && game.creditedGuessers.has(guesserKey),
    );
    const prevTurnReward = (alreadyCreditedThisTurn && game.turnGuesserRewards instanceof Map)
        ? game.turnGuesserRewards.get(guesserKey)
        : null;

    const record = {
        id: targetSocket.id,
        sessionId: sessionId || undefined,
        name: playerInfo.name,
        avatar: playerInfo.avatar,
        score: 0,
        turnPoints: prevTurnReward ? (Number(prevTurnReward.turnPoints) || 0) : 0,
        hasGuessed: alreadyCreditedThisTurn,
        isFirstGuesser: Boolean(prevTurnReward && prevTurnReward.isFirstGuesser),
        disconnected: false,
        joinedAt: Date.now(),
    };
    game.players.set(targetSocket.id, record);
    if (alreadyCreditedThisTurn) {
        if (!(game.guessedPlayers instanceof Set)) game.guessedPlayers = new Set();
        game.guessedPlayers.add(targetSocket.id);
    }
    if (!game.turnOrder.includes(targetSocket.id)) {
        game.turnOrder.push(targetSocket.id);
    }
    if (game.phase === 'lobby' || game.phase === 'ended') {
        if (!(game.inLobbyPlayers instanceof Set)) game.inLobbyPlayers = new Set();
        game.inLobbyPlayers.add(targetSocket.id);
    }
    game.lastActivityAt = Date.now();

    if (sessionId) targetSocket.sessionId = sessionId;
    targetSocket.player = { id: targetSocket.id, name: playerInfo.name, avatar: playerInfo.avatar };
    targetSocket.roomID = game.id;
    targetSocket.join(game.id);
    return { ok: true, alreadyMember: false };
}

function cancelAutoStart(io, game, broadcast = true) {
    if (!game || !game.timers) return;
    const wasActive = Boolean(game.timers.autoStart);
    if (game.timers.autoStart) {
        clearInterval(game.timers.autoStart);
        game.timers.autoStart = null;
    }
    game.autoStartEndsAt = null;
    if (broadcast && wasActive) {
        io.to(game.id).emit('autoStartCountdown', {
            active: false,
            secondsLeft: 0,
            minPlayers: game.minPlayers || DEFAULT_MIN_PLAYERS,
            playerCount: game.players.size,
        });
    }
}

/**
 * Public rooms automatically begin a 5-second start countdown once they reach minPlayers.
 * Cancels immediately if players leave below minPlayers, room switches to private, or host starts manually.
 */
function evaluateAutoStart(io, game) {
    if (!game || !games[game.id]) return;

    const minPlayers = Math.max(DEFAULT_MIN_PLAYERS, Math.min(game.maxPlayers, game.minPlayers || DEFAULT_MIN_PLAYERS));
    const shouldCountdown = Boolean(
        game.isPublic
        && game.autoStart
        && !game.hasCompletedGame
        && game.phase === 'lobby'
        && !game.started
        && game.players.size >= minPlayers
    );

    if (!shouldCountdown) {
        cancelAutoStart(io, game, true);
        return;
    }

    // Countdown already running — emit fresh snapshot for any new joiner
    if (game.timers.autoStart && game.autoStartEndsAt) {
        const remaining = Math.max(1, Math.ceil((game.autoStartEndsAt - Date.now()) / 1000));
        io.to(game.id).emit('autoStartCountdown', {
            active: true,
            secondsLeft: remaining,
            minPlayers,
            playerCount: game.players.size,
        });
        return;
    }

    game.autoStartEndsAt = Date.now() + PUBLIC_AUTOSTART_SEC * 1000;
    io.to(game.id).emit('autoStartCountdown', {
        active: true,
        secondsLeft: PUBLIC_AUTOSTART_SEC,
        minPlayers,
        playerCount: game.players.size,
    });

    game.timers.autoStart = setInterval(() => {
        const current = games[game.id];
        if (!current || !current.isPublic || !current.autoStart || current.phase !== 'lobby' || current.started) {
            cancelAutoStart(io, game, true);
            return;
        }
        const needed = Math.max(DEFAULT_MIN_PLAYERS, Math.min(current.maxPlayers, current.minPlayers || DEFAULT_MIN_PLAYERS));
        if (current.players.size < needed) {
            cancelAutoStart(io, current, true);
            return;
        }
        const remaining = Math.max(0, Math.ceil((current.autoStartEndsAt - Date.now()) / 1000));
        if (remaining > 0) {
            io.to(current.id).emit('autoStartCountdown', {
                active: true,
                secondsLeft: remaining,
                minPlayers: needed,
                playerCount: current.players.size,
            });
            return;
        }

        cancelAutoStart(io, current, false);
        const Game = require('./Game');
        const ownerSocket = io.of('/').sockets.get(current.ownerId) || null;
        new Game(io, ownerSocket).startRoomGame(current.id).catch(() => {});
    }, 1000);
}

/**
 * Push compatible waiting searchers into an open public lobby immediately in real time.
 */
function pullQueuedPlayers(io, game) {
    if (!game || !game.isPublic || game.phase !== 'lobby' || game.started) return 0;
    const queue = pruneQueue(io);
    if (queue.length === 0) return 0;

    let added = 0;
    const remaining = [];

    queue.forEach((entry) => {
        if (game.players.size >= game.maxPlayers || !doesRoomMatchPrefs(game, entry.filters)) {
            remaining.push(entry);
            return;
        }
        const peerSocket = io.of('/').sockets.get(entry.socketId);
        if (!peerSocket || peerSocket.roomID) {
            clearEntryTimeout(entry);
            return;
        }

        const claimed = claimRoomSlot(game, peerSocket, {
            name: entry.name,
            avatar: entry.avatar,
            sessionId: entry.sessionId || peerSocket.sessionId,
        });
        if (!claimed.ok) {
            remaining.push(entry);
            return;
        }

        clearEntryTimeout(entry);
        added += 1;

        const settings = buildPublicSettings(game);
        peerSocket.leave('roomDiscovery');
        peerSocket.emit('publicMatchFound', {
            gameID: game.id,
            isOwner: game.ownerId === peerSocket.id,
            settings,
        });
        peerSocket.emit('settingsUpdate', settings);
    });

    global.publicQueue = remaining;
    if (added > 0) {
        io.to(game.id).emit('updatePlayerList', buildLobbyPlayerList(game));
        evaluateAutoStart(io, game);
        syncRoomToD1(game).catch(() => {});
        broadcastPublicRooms(io).catch(() => {});
    }
    notifyQueueCounts(io);
    return added;
}

function createRoomState(id, ownerId, initial = {}) {
    const rounds = Math.round(clampNumber(initial.rounds, 1, 10, DEFAULT_ROUNDS));
    const timeSec = Math.round(clampNumber(initial.time, 20, 180, DEFAULT_DRAW_TIME_SEC));
    const maxPlayers = Math.round(clampNumber(initial.maxPlayers, 2, 12, DEFAULT_MAX_PLAYERS));
    const isPublic = Boolean(initial.isPublic);
    const minPlayers = Math.round(clampNumber(initial.minPlayers, 2, maxPlayers, DEFAULT_MIN_PLAYERS));
    const autoStart = initial.autoStart !== undefined ? Boolean(initial.autoStart) : isPublic;
    const hints = Math.round(clampNumber(initial.hints, 0, 3, 2));
    const wordCount = Math.round(clampNumber(initial.wordCount, 0, 12, 0));
    const difficulty = sanitizeDifficulty(initial.difficulty);
    const language = normalizeAnswerLanguage(initial.language);
    const categories = sanitizeCategories(initial.categories);
    const now = Date.now();

    return {
        id,
        roomName: sanitizeRoomName(initial.roomName || initial.room_name || '', ''),
        ownerId,
        ownerSessionId: sanitizeSessionId(initial.ownerSessionId || '') || ownerId,
        dbRoomId: initial.dbRoomId || null,
        hydratedFromD1: Boolean(initial.hydratedFromD1),
        isPublic,
        maxPlayers,
        minPlayers,
        autoStart,
        autoStartEndsAt: null,
        difficulty,
        rounds,
        time: timeSec * 1000,
        pickTime: WORD_PICK_TIME_SEC * 1000,
        resultsTime: TURN_END_TIME_SEC * 1000,
        customWords: [],
        probability: 0,
        language,
        categories,
        usedWords: new Set(),
        hints,
        wordCount,
        phase: 'lobby', // 'lobby' | 'choosing' | 'drawing' | 'roundEnd' | 'ended'
        started: false,
        startingLock: false,
        hasCompletedGame: false,
        inLobbyPlayers: new Set(),
        lastEndSnapshot: null,
        createdAt: now,
        lastActivityAt: now,
        gameSessionId: 0,
        currentRound: 0,
        turnOrder: [],
        drawnThisRound: new Set(),
        players: new Map(),
        disconnectedSessions: new Map(),
        drawer: null,
        drawerBaseScore: 0,
        pendingChoices: null,
        currentWord: '',
        maskedWord: '',
        hintSchedule: [],
        guessedPlayers: new Set(),
        creditedGuessers: new Set(),
        turnGuesserRewards: new Map(),
        firstGuesserId: null,
        turnStartTime: 0,
        turnEndsAt: 0,
        strokes: [],
        undoneStrokeIds: new Set(),
        serverStrokeSeq: 0,
        lastRoundEnd: null,
        lastEndReason: 'completed',
        timers: { tick: null, phase: null, autoStart: null },
        phaseResolver: null,
    };
}

async function hydrateRoomFromD1(rawCode) {
    const roomsService = getSharedRoomsService();
    const row = await roomsService.getRawRoomByCode(rawCode);
    if (!row) return null;

    if (games[row.room_code]) {
        return games[row.room_code];
    }

    const parsedSettings = roomsService.parseSettingsJson(row.settings_json);
    const recoveredMidMatch = row.status === 'STARTING' || row.status === 'PLAYING';
    const game = createRoomState(row.room_code, '', {
        ...parsedSettings,
        roomName: row.room_name,
        isPublic: row.visibility === 'PUBLIC',
        maxPlayers: Number(row.max_players) || DEFAULT_MAX_PLAYERS,
        dbRoomId: row.id,
        ownerSessionId: row.host_id,
        hydratedFromD1: true,
    });
    game.createdAt = Number(row.created_at) || Date.now();
    game.lastActivityAt = Number(row.updated_at) || Date.now();
    if (row.status === 'FINISHED') {
        game.phase = 'ended';
        game.hasCompletedGame = true;
    } else if (recoveredMidMatch) {
        game.phase = 'lobby';
        game.started = false;
        await roomsService.updateRoomStatus(row.room_code, 'WAITING').catch((err) => {
            console.error('[D1 RecoverStatus]', err);
        });
    }
    games[row.room_code] = game;
    return game;
}

function cleanupExpiredRooms(io) {
    const now = Date.now();
    let changedPublic = false;

    Object.keys(games).forEach((roomID) => {
        const game = games[roomID];
        if (!game) {
            delete games[roomID];
            return;
        }

        const graceSocketIds = new Set();
        if (game.disconnectedSessions instanceof Map) {
            game.disconnectedSessions.forEach((entry, sid) => {
                if (!entry || (entry.expiresAt && entry.expiresAt <= now)) {
                    if (entry && entry.timer) clearTimeout(entry.timer);
                    game.disconnectedSessions.delete(sid);
                } else if (entry.oldSocketId) {
                    graceSocketIds.add(entry.oldSocketId);
                }
            });
        }

        // Prune any ghost player records whose socket no longer exists and is NOT in reconnect grace window
        Array.from(game.players.keys()).forEach((pid) => {
            if (!io.of('/').sockets.get(pid) && !graceSocketIds.has(pid)) {
                game.players.delete(pid);
                game.turnOrder = game.turnOrder.filter((id) => id !== pid);
                game.guessedPlayers.delete(pid);
            }
        });

        const isEmpty = game.players.size === 0 && (!game.disconnectedSessions || game.disconnectedSessions.size === 0);
        const isIdleAbandoned = (game.phase === 'lobby' || game.phase === 'ended')
            && (now - (game.lastActivityAt || game.createdAt || now) > ROOM_IDLE_TTL_MS);

        if (isEmpty || isIdleAbandoned) {
            if (game.isPublic) changedPublic = true;
            clearRoomTimers(game);
            clearReconnectTimers(game);
            if (game.phaseResolver) {
                const resolve = game.phaseResolver;
                game.phaseResolver = null;
                resolve({ reason: 'roomExpired' });
            }
            if (!isEmpty) {
                io.to(roomID).emit('roomExpired', { roomID });
                Array.from(game.players.keys()).forEach((pid) => {
                    const s = io.of('/').sockets.get(pid);
                    if (s) {
                        s.leave(roomID);
                        if (s.roomID === roomID) s.roomID = null;
                    }
                });
            }
            delete games[roomID];
            getSharedRoomsService().deleteRoomByCode(roomID).catch((err) => {
                console.error('[D1 Cleanup Delete]', err);
            });
        }
    });

    getSharedRoomsService().cleanupExpiredRooms(now).catch((err) => {
        console.error('[D1 Cleanup Sweep]', err);
    });

    if (changedPublic) {
        notifyQueueCounts(io);
        broadcastPublicRooms(io).catch(() => {});
    }
}

function startRoomJanitor(io) {
    if (janitorTimer) return;
    janitorTimer = setInterval(() => {
        cleanupExpiredRooms(io);
        pruneQueue(io);
    }, JANITOR_INTERVAL_MS);
    if (typeof janitorTimer.unref === 'function') {
        janitorTimer.unref();
    }
}

class Room {
    constructor(io, socket) {
        this.io = io;
        this.socket = socket;
    }

    _findBestOpenPublicRoom(prefs = {}) {
        const candidates = Object.keys(games)
            .map((id) => games[id])
            .filter((g) => doesRoomMatchPrefs(g, prefs));

        if (candidates.length === 0) return null;

        // Fill the most populated waiting public lobby first (oldest first on tie)
        candidates.sort((a, b) => {
            if (b.players.size !== a.players.size) return b.players.size - a.players.size;
            return (a.createdAt || 0) - (b.createdAt || 0);
        });
        return candidates[0];
    }

    async createPrivateRoom(payload) {
        const { io, socket } = this;
        removeFromQueue(socket.id);

        // Prevent duplicate room membership across multiple rooms
        if (socket.roomID && games[socket.roomID]) {
            socket.emit('roomError', { message: 'Already inside an active room.' });
            return;
        }

        const name = sanitizePlayerName(payload && payload.name);
        if (!name) {
            socket.emit('roomError', { message: 'تکایە ناوت بنووسە' });
            return;
        }
        const avatar = sanitizeAvatar(payload && payload.avatar);
        const sessionId = sanitizeSessionId((payload && payload.sessionId) || socket.sessionId);
        const initialSettings = (payload && typeof payload.settings === 'object' && payload.settings) || {};
        const customRoomName = sanitizeRoomName(
            (payload && (payload.roomName || payload.room_name)) || initialSettings.roomName || `${name}'s Room`,
            `${name}'s Room`,
        );
        const id = await generateUniqueRoomCodeAsync();
        const game = createRoomState(id, socket.id, {
            ...initialSettings,
            roomName: customRoomName,
            ownerSessionId: sessionId || socket.id,
        });
        games[id] = game;

        claimRoomSlot(game, socket, { name, avatar, sessionId });
        await syncRoomToD1(game, {
            roomName: customRoomName,
        });

        const settings = buildPublicSettings(game);
        socket.leave('roomDiscovery');
        socket.emit('newPrivateRoom', {
            gameID: id,
            isOwner: true,
            settings,
        });
        io.to(id).emit('updatePlayerList', buildLobbyPlayerList(game));

        if (game.isPublic) {
            pullQueuedPlayers(io, game);
            broadcastPublicRooms(io).catch(() => {});
        }
    }

    async createPublicRoom(payload) {
        const initial = (payload && typeof payload.settings === 'object' && payload.settings) || {};
        return this.createPrivateRoom({
            ...(payload || {}),
            settings: {
                ...initial,
                isPublic: true,
                autoStart: initial.autoStart !== undefined ? Boolean(initial.autoStart) : true,
            },
        });
    }

    async findPublicGame(player) {
        const { io, socket } = this;
        const name = sanitizePlayerName(player && player.name);
        if (!name) {
            socket.emit('roomError', { message: 'تکایە ناوت بنووسە' });
            return;
        }
        const avatar = sanitizeAvatar(player && player.avatar);
        const sessionId = sanitizeSessionId((player && player.sessionId) || socket.sessionId);

        // Prevent duplicate room membership
        if (socket.roomID && games[socket.roomID]) {
            const existing = games[socket.roomID];
            socket.emit('publicMatchFound', {
                gameID: existing.id,
                isOwner: existing.ownerId === socket.id,
                settings: buildPublicSettings(existing),
            });
            return;
        }

        const filters = {
            language: sanitizeMatchLanguage(player && player.language),
            difficulty: sanitizeDifficulty(player && player.difficulty),
        };

        // Always clear any previous queue entry & timer for this socket first
        removeFromQueue(socket.id);

        // 1) Look for an existing real PUBLIC room still in lobby with open slot matching settings
        const openGame = this._findBestOpenPublicRoom(filters);
        if (openGame) {
            const claimed = claimRoomSlot(openGame, socket, { name, avatar, sessionId });
            if (claimed.ok) {
                await syncRoomToD1(openGame);
                const settings = buildPublicSettings(openGame);
                socket.emit('publicMatchFound', {
                    gameID: openGame.id,
                    isOwner: openGame.ownerId === socket.id,
                    settings,
                });
                socket.emit('settingsUpdate', settings);
                io.to(openGame.id).emit('updatePlayerList', buildLobbyPlayerList(openGame));
                evaluateAutoStart(io, openGame);
                notifyQueueCounts(io);
                broadcastPublicRooms(io).catch(() => {});
                return;
            }
        }

        // 2) Check if another real compatible player is currently waiting in the matchmaking queue
        const compatibleWaiter = pruneQueue(io).find(
            (entry) => entry.socketId !== socket.id && arePrefsCompatible(entry.filters, filters)
        );
        if (compatibleWaiter) {
            const waiterSocket = io.of('/').sockets.get(compatibleWaiter.socketId);
            if (waiterSocket && !waiterSocket.roomID) {
                removeFromQueue(compatibleWaiter.socketId);
                removeFromQueue(socket.id);

                const id = await generateUniqueRoomCodeAsync();
                const shared = resolveSharedSettings(compatibleWaiter.filters, filters);
                const game = createRoomState(id, waiterSocket.id, {
                    roomName: `${compatibleWaiter.name}'s Room`,
                    isPublic: true,
                    autoStart: true,
                    minPlayers: 2,
                    maxPlayers: DEFAULT_MAX_PLAYERS,
                    language: shared.language,
                    difficulty: shared.difficulty,
                    ownerSessionId: compatibleWaiter.sessionId || waiterSocket.id,
                });
                games[id] = game;

                claimRoomSlot(game, waiterSocket, {
                    name: compatibleWaiter.name,
                    avatar: compatibleWaiter.avatar,
                    sessionId: compatibleWaiter.sessionId || waiterSocket.sessionId,
                });
                claimRoomSlot(game, socket, { name, avatar, sessionId });
                await syncRoomToD1(game);

                const pubSettings = buildPublicSettings(game);
                waiterSocket.leave('roomDiscovery');
                socket.leave('roomDiscovery');
                waiterSocket.emit('publicMatchFound', { gameID: id, isOwner: true, settings: pubSettings });
                socket.emit('publicMatchFound', { gameID: id, isOwner: false, settings: pubSettings });
                io.to(id).emit('updatePlayerList', buildLobbyPlayerList(game));

                // Pull any additional compatible queued players into remaining slots
                pullQueuedPlayers(io, game);
                evaluateAutoStart(io, game);
                broadcastPublicRooms(io).catch(() => {});
                return;
            }
        }

        // 3) No room or compatible player available yet -> enter server-timed 60s matchmaking queue
        const startedAt = Date.now();
        const expiresAt = startedAt + SEARCH_TIMEOUT_MS;
        const entry = {
            socketId: socket.id,
            sessionId,
            name,
            avatar,
            filters,
            startedAt,
            expiresAt,
            timeoutId: null,
        };

        entry.timeoutId = setTimeout(() => {
            const wasRemoved = removeFromQueue(socket.id);
            if (!wasRemoved) return;
            const liveSocket = io.of('/').sockets.get(socket.id);
            if (liveSocket && !liveSocket.roomID) {
                liveSocket.emit('publicMatchTimeout', {
                    elapsedSec: Math.round(SEARCH_TIMEOUT_MS / 1000),
                    openPublicRooms: countOpenPublicRooms(),
                    filters,
                });
            }
            notifyQueueCounts(io);
        }, SEARCH_TIMEOUT_MS);

        if (typeof entry.timeoutId.unref === 'function') {
            entry.timeoutId.unref();
        }

        getQueue().push(entry);
        notifyQueueCounts(io);
    }

    cancelPublicSearch() {
        const { io, socket } = this;
        const removed = removeFromQueue(socket.id);
        socket.emit('publicSearchCancelled');
        if (removed) {
            notifyQueueCounts(io);
        }
    }

    async joinRoom(data) {
        const { io, socket } = this;
        const wasSearching = removeFromQueue(socket.id);
        if (wasSearching) notifyQueueCounts(io);

        let { roomID, game } = resolveRoomByCode(data && data.id);
        if (!game && roomID) {
            game = await hydrateRoomFromD1(roomID);
        }
        if (!game) {
            socket.emit('roomNotFound');
            return;
        }

        const name = sanitizePlayerName(data && data.player && data.player.name);
        if (!name) {
            socket.emit('roomError', { message: 'تکایە ناوت بنووسە' });
            return;
        }
        const avatar = sanitizeAvatar(data && data.player && data.player.avatar);
        const sessionId = sanitizeSessionId((data && (data.sessionId || (data.player && data.player.sessionId))) || socket.sessionId);

        const roomsService = getSharedRoomsService();
        const memberKey = sessionId || socket.id;
        const d1Join = await roomsService.joinRoomAtomic(roomID, {
            memberKey,
            displayName: name,
            allowActiveJoin: game.phase !== 'lobby',
        });

        if (!d1Join.ok && d1Join.code === 'ROOM_FULL') {
            socket.emit('roomFull', { maxPlayers: game.maxPlayers || DEFAULT_MAX_PLAYERS });
            return;
        }

        // Atomic slot reservation & duplicate membership prevention
        const claimed = claimRoomSlot(game, socket, { name, avatar, sessionId });
        if (!claimed.ok) {
            if (!d1Join.alreadyJoined && d1Join.ok) {
                roomsService.leaveRoomAtomic(roomID, { memberKey }).catch(() => {});
            }
            if (claimed.reason === 'roomFull') {
                socket.emit('roomFull', { maxPlayers: claimed.maxPlayers });
            } else {
                socket.emit('roomError', { message: 'Cannot join another room while in a room.' });
            }
            return;
        }

        if (!game.ownerId || (game.ownerSessionId && memberKey === game.ownerSessionId)) {
            game.ownerId = socket.id;
        }
        if (!d1Join.ok) {
            await syncRoomToD1(game, { syncMembers: !game.hydratedFromD1 });
        }

        if (game.phase === 'lobby') {
            socket.leave('roomDiscovery');
            const isOwner = game.ownerId === socket.id;
            const settings = buildPublicSettings(game, isOwner);
            socket.emit('joinedLobby', {
                gameID: roomID,
                isOwner,
                settings,
                hasCompletedGame: Boolean(game.hasCompletedGame),
                lastWinner: buildLastWinner(game),
            });
            socket.emit('settingsUpdate', buildPublicSettings(game));
            io.to(roomID).emit('updatePlayerList', buildLobbyPlayerList(game));
            evaluateAutoStart(io, game);
            if (game.isPublic) {
                notifyQueueCounts(io);
                broadcastPublicRooms(io).catch(() => {});
            }
            return;
        }

        if (game.phase === 'ended') {
            if (!(game.inLobbyPlayers instanceof Set)) game.inLobbyPlayers = new Set();
            game.inLobbyPlayers.add(socket.id);
            const isOwner = game.ownerId === socket.id;
            const settings = buildPublicSettings(game, isOwner);
            socket.emit('joinedLobby', {
                gameID: roomID,
                isOwner,
                settings,
                hasCompletedGame: true,
                lastWinner: buildLastWinner(game),
            });
            socket.emit('settingsUpdate', buildPublicSettings(game));
            io.to(roomID).emit('updatePlayerList', buildLobbyPlayerList(game));
            io.to(roomID).emit('endGamePlayersUpdate', buildEndGamePlayersPayload(game, roomID));
            return;
        }

        // Active game (choosing / drawing / roundEnd) — late joiner starts with 0 points
        if (game.phase === 'drawing') {
            recalculateDrawerScore(game);
        }

        const scoreboard = emitActiveGameSync(socket, roomID, game);

        io.to(roomID).emit('updateScoreboard', { players: scoreboard });
        io.to(roomID).emit('systemMessage', {
            message: `${name} هاتە ناو یارییەکەوە (0 خاڵ)`,
        });
    }

    /**
     * Safely returns a player from the completed game results screen back into the
     * EXACT same room lobby without closing the room, dropping players, or resetting settings.
     * Handles players returning at different times and races against host rematch start.
     */
    returnToLobby() {
        const { io, socket } = this;
        const roomID = socket.roomID;
        const game = roomID ? games[roomID] : null;
        if (!game || !game.players.has(socket.id)) {
            socket.emit('roomError', { message: 'ژوورەکە بەردەست نییە.' });
            return;
        }

        // Concurrency guard: if host just started the next match, sync player into active game!
        if (game.started && (game.phase === 'choosing' || game.phase === 'drawing' || game.phase === 'roundEnd')) {
            emitActiveGameSync(socket, roomID, game);
            return;
        }

        if (!(game.inLobbyPlayers instanceof Set)) {
            game.inLobbyPlayers = new Set();
        }
        game.inLobbyPlayers.add(socket.id);
        game.lastActivityAt = Date.now();

        // Clear per-turn transient flags for the returning player (frozen final standings stay in lastEndSnapshot)
        const playerRecord = game.players.get(socket.id);
        if (playerRecord) {
            playerRecord.turnPoints = 0;
            playerRecord.hasGuessed = false;
            playerRecord.isFirstGuesser = false;
        }

        // Cancel any stale auto-start timer so post-game lobby stays calmly under host control
        cancelAutoStart(io, game, false);

        // Once all connected players are back in lobby, promote room phase back to 'lobby'
        const allReturned = game.players.size > 0
            && Array.from(game.players.keys()).every((pid) => game.inLobbyPlayers.has(pid));
        const becameLobby = game.phase === 'ended' && allReturned;
        if (becameLobby) {
            game.phase = 'lobby';
            getSharedRoomsService().updateRoomStatus(roomID, 'WAITING').catch((err) => {
                console.error('[D1 ReturnToLobby]', err);
            });
        }

        const isOwner = game.ownerId === socket.id;
        const settings = buildPublicSettings(game, isOwner);
        const players = buildLobbyPlayerList(game);
        const inLobbyCount = players.filter((p) => p.inLobby).length;

        socket.emit('returnedToLobby', {
            gameID: roomID,
            isOwner,
            settings,
            players,
            hasCompletedGame: Boolean(game.hasCompletedGame),
            lastWinner: buildLastWinner(game),
            inLobbyCount,
            totalPlayers: players.length,
        });

        // Broadcast fresh lobby presence to everyone in the room
        io.to(roomID).emit('updatePlayerList', players);

        // Keep players still viewing the results screen updated live on who returned
        if (game.phase === 'ended') {
            io.to(roomID).emit('endGamePlayersUpdate', buildEndGamePlayersPayload(game, roomID));
        } else if (becameLobby && game.isPublic) {
            pullQueuedPlayers(io, game);
            notifyQueueCounts(io);
            broadcastPublicRooms(io).catch(() => {});
        }
    }

    async rejoinRoom(data = {}) {
        const { io, socket } = this;
        const rawCode = data.roomID || data.id || '';
        let { roomID, game } = resolveRoomByCode(rawCode);
        const sessionId = sanitizeSessionId(data.sessionId || socket.sessionId);

        const wasHydrated = !game && Boolean(roomID);
        if (!game && roomID) {
            game = await hydrateRoomFromD1(roomID);
        }

        if (!game) {
            socket.emit('rejoinFailed', { reason: 'notFound', roomID });
            return;
        }
        if (sessionId) socket.sessionId = sessionId;

        const cleanName = sanitizePlayerName(data.player && data.player.name);
        const cleanAvatar = data.player && data.player.avatar ? sanitizeAvatar(data.player.avatar) : '';
        const roomsService = getSharedRoomsService();

        let restored = false;
        if (sessionId && game.disconnectedSessions instanceof Map && game.disconnectedSessions.has(sessionId)) {
            restored = Boolean(migrateDisconnectedPlayer(game, socket, sessionId, {
                name: cleanName,
                avatar: cleanAvatar,
            }));
            if (restored) {
                await roomsService.joinRoomAtomic(roomID, {
                    memberKey: sessionId,
                    displayName: cleanName,
                    allowActiveJoin: true,
                }).catch(() => {});
            }
        }

        if (!restored && wasHydrated && sessionId && game.dbRoomId) {
            const members = await roomsService.getRoomMembers(game.dbRoomId);
            const matched = members.find((m) => m.member_key === sessionId);
            if (matched) {
                const claimed = claimRoomSlot(game, socket, {
                    name: cleanName || matched.display_name || 'Player',
                    avatar: cleanAvatar || sanitizeAvatar(''),
                    sessionId,
                });
                if (claimed.ok) {
                    if (game.ownerSessionId === sessionId || matched.role === 'HOST') {
                        game.ownerId = socket.id;
                        game.ownerSessionId = sessionId;
                    }
                    await roomsService.joinRoomAtomic(roomID, {
                        memberKey: sessionId,
                        displayName: cleanName || matched.display_name || '',
                        allowActiveJoin: true,
                    }).catch(() => {});
                    restored = true;
                }
            }
        }

        if (!restored && game.players.has(socket.id)) {
            restored = true;
            const rec = game.players.get(socket.id);
            if (rec) rec.disconnected = false;
        }

        if (!restored) {
            // Grace expired or room still has room -> attempt normal join if player name is valid
            if (cleanName && game.players.size < (game.maxPlayers || DEFAULT_MAX_PLAYERS)) {
                await this.joinRoom({
                    id: roomID,
                    sessionId,
                    player: { name: cleanName, avatar: cleanAvatar || sanitizeAvatar('') },
                });
                if (socket.roomID === roomID) {
                    socket.emit('rejoinedRoom', { roomID, phase: game.phase, asNew: true });
                }
                return;
            }
            socket.emit('rejoinFailed', { reason: 'expired', roomID });
            return;
        }

        const isOwner = game.ownerId === socket.id;
        if (game.phase === 'lobby') {
            socket.emit('joinedLobby', {
                gameID: roomID,
                isOwner,
                settings: buildPublicSettings(game, isOwner),
                hasCompletedGame: Boolean(game.hasCompletedGame),
                lastWinner: buildLastWinner(game),
            });
            socket.emit('settingsUpdate', buildPublicSettings(game));
            io.to(roomID).emit('updatePlayerList', buildLobbyPlayerList(game));
            evaluateAutoStart(io, game);
        } else if (game.phase === 'ended') {
            if (game.inLobbyPlayers instanceof Set && game.inLobbyPlayers.has(socket.id)) {
                socket.emit('joinedLobby', {
                    gameID: roomID,
                    isOwner,
                    settings: buildPublicSettings(game, isOwner),
                    hasCompletedGame: true,
                    lastWinner: buildLastWinner(game),
                });
                socket.emit('settingsUpdate', buildPublicSettings(game));
            } else {
                socket.emit('syncGameEnded', {
                    ...buildEndGamePlayersPayload(game, roomID),
                    rounds: game.rounds,
                    isPublic: Boolean(game.isPublic),
                });
            }
            io.to(roomID).emit('updatePlayerList', buildLobbyPlayerList(game));
            io.to(roomID).emit('endGamePlayersUpdate', buildEndGamePlayersPayload(game, roomID));
        } else {
            // Active game ('choosing' | 'drawing' | 'roundEnd')
            const scoreboard = emitActiveGameSync(socket, roomID, game);
            if (game.drawer === socket.id) {
                if (game.phase === 'choosing' && Array.isArray(game.pendingChoices)) {
                    socket.emit('chooseWord', {
                        words: game.pendingChoices,
                        pickTime: Math.max(1000, (game.turnEndsAt || Date.now()) - Date.now()),
                    });
                } else if (game.phase === 'drawing' && game.currentWord) {
                    socket.emit('wordSelected', { word: game.currentWord, autoPicked: false });
                }
            }
            io.to(roomID).emit('updateScoreboard', { players: scoreboard });
        }

        socket.emit('rejoinedRoom', { roomID, phase: game.phase, restored: true });
    }

    async subscribeRoomDiscovery(filters = {}) {
        const { socket } = this;
        socket.join('roomDiscovery');
        const rooms = await listDiscoverablePublicRooms(filters || {});
        socket.emit('publicRoomsList', {
            rooms,
            serverTime: Date.now(),
        });
    }

    unsubscribeRoomDiscovery() {
        this.socket.leave('roomDiscovery');
    }

    async quickJoinRoom(payload = {}) {
        const { io, socket } = this;
        const name = sanitizePlayerName(payload && payload.name);
        if (!name) {
            socket.emit('roomError', { message: 'تکایە ناوت بنووسە' });
            return;
        }
        const avatar = sanitizeAvatar(payload && payload.avatar);
        const sessionId = sanitizeSessionId((payload && payload.sessionId) || socket.sessionId);

        if (socket.roomID && games[socket.roomID]) {
            const existing = games[socket.roomID];
            socket.emit('joinedLobby', {
                gameID: existing.id,
                isOwner: existing.ownerId === socket.id,
                settings: buildPublicSettings(existing, existing.ownerId === socket.id),
                hasCompletedGame: Boolean(existing.hasCompletedGame),
                lastWinner: buildLastWinner(existing),
            });
            return;
        }

        const filters = {
            language: sanitizeMatchLanguage(payload && payload.language),
            difficulty: sanitizeDifficulty(payload && payload.difficulty),
        };

        const candidates = await listDiscoverablePublicRooms(filters);
        const roomsService = getSharedRoomsService();

        for (let i = 0; i < candidates.length; i += 1) {
            const candidate = candidates[i];
            const roomID = candidate.room_code;
            // eslint-disable-next-line no-await-in-loop
            let game = games[roomID] || await hydrateRoomFromD1(roomID);
            if (!game || !game.isPublic || game.phase !== 'lobby' || game.started) {
                continue;
            }
            if (game.players.size >= (game.maxPlayers || DEFAULT_MAX_PLAYERS)) {
                continue;
            }

            const memberKey = sessionId || socket.id;
            // eslint-disable-next-line no-await-in-loop
            const d1Join = await roomsService.joinRoomAtomic(roomID, {
                memberKey,
                displayName: name,
                allowActiveJoin: false,
            });
            if (!d1Join.ok) {
                continue;
            }

            const claimed = claimRoomSlot(game, socket, { name, avatar, sessionId });
            if (!claimed.ok) {
                if (!d1Join.alreadyJoined) {
                    roomsService.leaveRoomAtomic(roomID, { memberKey }).catch(() => {});
                }
                continue;
            }

            if (!game.ownerId || (game.ownerSessionId && memberKey === game.ownerSessionId)) {
                game.ownerId = socket.id;
            }

            removeFromQueue(socket.id);
            socket.leave('roomDiscovery');

            const isOwner = game.ownerId === socket.id;
            const settings = buildPublicSettings(game, isOwner);
            socket.emit('publicMatchFound', {
                gameID: roomID,
                isOwner,
                settings,
                quickJoin: true,
            });
            socket.emit('settingsUpdate', buildPublicSettings(game));
            io.to(roomID).emit('updatePlayerList', buildLobbyPlayerList(game));
            evaluateAutoStart(io, game);
            notifyQueueCounts(io);
            broadcastPublicRooms(io).catch(() => {});
            return;
        }

        const freshRooms = await listDiscoverablePublicRooms();
        socket.emit('quickJoinNoRooms', {
            filters,
            openPublicRooms: freshRooms.length,
            rooms: freshRooms,
        });
    }

    async joinRandomRoom() {
        const { socket } = this;
        const available = this._findBestOpenPublicRoom({});
        if (!available) {
            socket.emit('noRandomRoom');
            return;
        }
        socket.emit('randomRoomFound', { gameID: available.id });
    }

    updateSettings(data) {
        const { io, socket } = this;
        const game = games[socket.roomID];
        if (!game || !data) return;
        // Security: only room owner can update settings, and only while not mid-match
        if (game.ownerId !== socket.id || game.started || (game.phase !== 'lobby' && game.phase !== 'ended')) return;

        const wasPublic = game.isPublic;
        const customWords = Array.isArray(data.customWords)
            ? Array.from(new Set(
                data.customWords
                    .filter((w) => typeof w === 'string')
                    .map((w) => w.trim().replace(/\s+/g, ' ').slice(0, 40))
                    .filter((w) => w.length > 0)
            )).slice(0, 200)
            : game.customWords;

        game.rounds = Math.round(clampNumber(data.rounds, 1, 10, game.rounds || DEFAULT_ROUNDS));
        game.time = Math.round(clampNumber(data.time, 20, 180, Math.round(game.time / 1000) || DEFAULT_DRAW_TIME_SEC)) * 1000;
        if (data.maxPlayers !== undefined) {
            const minAllowed = Math.max(2, game.players.size);
            game.maxPlayers = Math.round(clampNumber(data.maxPlayers, minAllowed, 12, game.maxPlayers));
        }
        if (data.minPlayers !== undefined) {
            game.minPlayers = Math.round(clampNumber(data.minPlayers, 2, game.maxPlayers, game.minPlayers || 2));
        } else {
            game.minPlayers = Math.min(game.minPlayers || 2, game.maxPlayers);
        }
        if (data.difficulty !== undefined) {
            game.difficulty = sanitizeDifficulty(data.difficulty);
        }
        if (data.isPublic !== undefined) {
            game.isPublic = Boolean(data.isPublic);
            if (!wasPublic && game.isPublic && data.autoStart === undefined) {
                game.autoStart = true;
            } else if (wasPublic && !game.isPublic && data.autoStart === undefined) {
                game.autoStart = false;
            }
        }
        if (data.autoStart !== undefined) {
            game.autoStart = Boolean(data.autoStart);
        }
        game.probability = clampNumber(data.probability, 0, 1, game.probability || 0);
        game.customWords = customWords;
        const prevLanguage = game.language;
        if (data.language !== undefined) {
            game.language = normalizeAnswerLanguage(data.language);
        }
        let categoriesChanged = false;
        if (data.categories !== undefined) {
            const nextCategories = sanitizeCategories(data.categories);
            categoriesChanged = !areCategoryListsEqual(game.categories, nextCategories);
            game.categories = nextCategories;
        }
        if (categoriesChanged || game.language !== prevLanguage) {
            game.usedWords = new Set();
        }
        game.hints = Math.round(clampNumber(data.hints, 0, 3, game.hints));
        game.wordCount = Math.round(clampNumber(data.wordCount, 0, 12, game.wordCount));
        game.lastActivityAt = Date.now();

        const updated = buildPublicSettings(game);
        socket.to(socket.roomID).emit('settingsUpdate', updated);
        syncRoomToD1(game, { syncMembers: false });

        if (game.isPublic) {
            pullQueuedPlayers(io, game);
            broadcastPublicRooms(io).catch(() => {});
        } else if (wasPublic) {
            notifyQueueCounts(io);
            broadcastPublicRooms(io).catch(() => {});
        }
        evaluateAutoStart(io, game);
    }

    updateProfile(data = {}) {
        const { io, socket } = this;
        const roomID = socket.roomID;
        const game = roomID ? games[roomID] : null;
        if (!game || !game.players.has(socket.id)) return;

        const playerRecord = game.players.get(socket.id);
        let changed = false;

        if (data && data.avatar !== undefined) {
            const nextAvatar = sanitizeAvatar(data.avatar);
            if (nextAvatar && nextAvatar !== playerRecord.avatar) {
                playerRecord.avatar = nextAvatar;
                if (socket.player) socket.player.avatar = nextAvatar;
                changed = true;
            }
        }

        if (data && data.name !== undefined) {
            const nextName = sanitizePlayerName(data.name);
            if (nextName && nextName !== playerRecord.name) {
                playerRecord.name = nextName;
                if (socket.player) socket.player.name = nextName;
                changed = true;
            }
        }

        if (!changed) return;
        game.lastActivityAt = Date.now();

        if (game.lastEndSnapshot) {
            if (Array.isArray(game.lastEndSnapshot.standings)) {
                game.lastEndSnapshot.standings = game.lastEndSnapshot.standings.map((p) => (
                    p && p.id === socket.id
                        ? { ...p, avatar: playerRecord.avatar, name: playerRecord.name }
                        : p
                ));
            }
            if (Array.isArray(game.lastEndSnapshot.topThree)) {
                game.lastEndSnapshot.topThree = game.lastEndSnapshot.topThree.map((p) => (
                    p && p.id === socket.id
                        ? { ...p, avatar: playerRecord.avatar, name: playerRecord.name }
                        : p
                ));
            }
        }

        io.to(roomID).emit('updatePlayerList', buildLobbyPlayerList(game));

        if (game.phase === 'choosing' || game.phase === 'drawing' || game.phase === 'roundEnd') {
            io.to(roomID).emit('updateScoreboard', { players: formatScoreboard(game) });
        } else if (game.phase === 'ended') {
            io.to(roomID).emit('endGamePlayersUpdate', buildEndGamePlayersPayload(game, roomID));
        }
    }
}

Room.SEARCH_TIMEOUT_MS = SEARCH_TIMEOUT_MS;
Room.PUBLIC_AUTOSTART_SEC = PUBLIC_AUTOSTART_SEC;
Room.sanitizeSessionId = sanitizeSessionId;
Room.removeFromQueue = removeFromQueue;
Room.notifyQueueCounts = notifyQueueCounts;
Room.pullQueuedPlayers = pullQueuedPlayers;
Room.evaluateAutoStart = evaluateAutoStart;
Room.cancelAutoStart = cancelAutoStart;
Room.countOpenPublicRooms = countOpenPublicRooms;
Room.buildLivePublicWaitingRooms = buildLivePublicWaitingRooms;
Room.listDiscoverablePublicRooms = listDiscoverablePublicRooms;
Room.broadcastPublicRooms = broadcastPublicRooms;
Room.cleanupExpiredRooms = cleanupExpiredRooms;
Room.startRoomJanitor = startRoomJanitor;
Room.buildLobbyPlayerList = buildLobbyPlayerList;
Room.buildPublicSettings = buildPublicSettings;
Room.buildLastWinner = buildLastWinner;
Room.buildEndGamePlayersPayload = buildEndGamePlayersPayload;

module.exports = Room;
