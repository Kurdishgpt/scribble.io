/* global games */
const { formatScoreboard, recalculateDrawerScore, clearRoomTimers, clearReconnectTimers } = require('./helpers');
const Room = require('./Rooms');
const Game = require('./Game');
const { getSharedRoomsService } = require('../db/roomsService');

const RECONNECT_GRACE_MS = 10000;

class Disconnect {
    constructor(io, socket) {
        this.io = io;
        this.socket = socket;
    }

    static finalizePlayerRemoval(io, roomID, playerId, departingFallback = null) {
        const game = games[roomID];
        if (!game) return;

        const departing = game.players.get(playerId) || departingFallback;
        if (!departing && !game.players.has(playerId)) return;

        if (departing) {
            io.to(roomID).emit('disconnection', {
                id: playerId,
                name: departing.name,
                avatar: departing.avatar,
            });
        }

        game.players.delete(playerId);
        game.turnOrder = game.turnOrder.filter((pid) => pid !== playerId);
        game.guessedPlayers.delete(playerId);
        if (game.inLobbyPlayers instanceof Set) {
            game.inLobbyPlayers.delete(playerId);
        }

        const hasGraceHolders = game.disconnectedSessions instanceof Map && game.disconnectedSessions.size > 0;
        const departingKey = (departing && departing.sessionId) || playerId;

        if (game.players.size === 0 && !hasGraceHolders) {
            const wasPublic = Boolean(game.isPublic);
            clearRoomTimers(game);
            clearReconnectTimers(game);
            if (game.phaseResolver) {
                const resolve = game.phaseResolver;
                game.phaseResolver = null;
                resolve({ reason: 'roomEmpty' });
            }
            delete games[roomID];
            getSharedRoomsService().leaveRoomAtomic(roomID, {
                memberKey: departingKey,
                deleteWhenEmpty: true,
            }).catch((err) => {
                console.error('[D1 LeaveEmpty]', err);
            });
            if (wasPublic) {
                Room.notifyQueueCounts(io);
                Room.broadcastPublicRooms(io).catch(() => {});
            }
            return;
        }

        getSharedRoomsService().leaveRoomAtomic(roomID, {
            memberKey: departingKey,
        }).catch((err) => {
            console.error('[D1 Leave]', err);
        });

        if (game.players.size === 0) {
            if (game.isPublic) {
                Room.broadcastPublicRooms(io).catch(() => {});
            }
            return;
        }

        game.lastActivityAt = Date.now();

        // Transfer ownership if host left
        if (game.ownerId === playerId) {
            const [nextOwnerId] = game.turnOrder;
            if (nextOwnerId) {
                game.ownerId = nextOwnerId;
                const nextOwner = game.players.get(nextOwnerId);
                game.ownerSessionId = (nextOwner && nextOwner.sessionId) || nextOwnerId;
                io.to(nextOwnerId).emit('ownerChanged', { isOwner: true });
            }
        }

        // In lobby: refresh player list, re-check public auto-start, and fill freed slot from queue
        if (game.phase === 'lobby') {
            io.to(roomID).emit('updatePlayerList', Room.buildLobbyPlayerList(game));
            Room.evaluateAutoStart(io, game);
            if (game.isPublic) {
                Room.pullQueuedPlayers(io, game);
                Room.broadcastPublicRooms(io).catch(() => {});
            }
            return;
        }

        // On game-ended screen (staggered return to lobby): keep BOTH lobby & results viewers synced
        if (game.phase === 'ended') {
            const allRemainingInLobby = game.inLobbyPlayers instanceof Set
                && game.players.size > 0
                && Array.from(game.players.keys()).every((pid) => game.inLobbyPlayers.has(pid));
            if (allRemainingInLobby) {
                game.phase = 'lobby';
                getSharedRoomsService().updateRoomStatus(roomID, 'WAITING').catch((err) => {
                    console.error('[D1 Disconnect LobbyStatus]', err);
                });
            }
            io.to(roomID).emit('updatePlayerList', Room.buildLobbyPlayerList(game));
            io.to(roomID).emit('endGamePlayersUpdate', Room.buildEndGamePlayersPayload(game, roomID));
            if (allRemainingInLobby && game.isPublic) {
                Room.pullQueuedPlayers(io, game);
                Room.notifyQueueCounts(io);
                Room.broadcastPublicRooms(io).catch(() => {});
            }
            return;
        }

        // Active game ('choosing' | 'drawing' | 'roundEnd')
        if (departing && departing.name) {
            io.to(roomID).emit('systemMessage', {
                message: `${departing.name} ژوورەکەی جێهێشت`,
            });
        }

        // Fewer than 2 players remain -> end the game immediately
        if (game.players.size < 2) {
            if (game.phaseResolver) {
                const resolve = game.phaseResolver;
                game.phaseResolver = null;
                resolve({ reason: 'notEnoughPlayers' });
            }
            new Game(io, null).endGame(roomID, 'notEnoughPlayers');
            return;
        }

        // Drawer left -> end the current turn immediately
        if (game.drawer === playerId && (game.phase === 'choosing' || game.phase === 'drawing')) {
            if (game.phaseResolver) {
                const resolve = game.phaseResolver;
                game.phaseResolver = null;
                resolve({ reason: 'drawerLeft' });
            }
            return;
        }

        // Non-drawer left while >= 2 players remain
        if (game.phase === 'drawing') {
            recalculateDrawerScore(game);
            io.to(roomID).emit('updateScoreboard', { players: formatScoreboard(game) });

            // Check if all remaining active non-drawer players have now guessed
            const allRemainingGuessed = Array.from(game.players.keys())
                .filter((pid) => pid !== game.drawer)
                .every((pid) => game.guessedPlayers.has(pid));

            if (allRemainingGuessed && game.phaseResolver) {
                const resolve = game.phaseResolver;
                game.phaseResolver = null;
                resolve({ reason: 'allGuessed' });
            }
        } else {
            io.to(roomID).emit('updateScoreboard', { players: formatScoreboard(game) });
        }
    }

    onDisconnect({ immediate = false } = {}) {
        const { io, socket } = this;
        if (Room.removeFromQueue(socket.id)) {
            Room.notifyQueueCounts(io);
        }

        const { roomID } = socket;
        if (!roomID || !games[roomID]) {
            socket.roomID = null;
            return;
        }

        const game = games[roomID];
        const departing = game.players.get(socket.id) || socket.player;
        const sid = Room.sanitizeSessionId(socket.sessionId || (departing && departing.sessionId));

        socket.leave(roomID);
        socket.roomID = null;

        // If unexpected network drop and client has a sessionId, hold seat for brief mobile reconnect
        if (!immediate && departing && game.players.has(socket.id) && sid) {
            departing.disconnected = true;
            game.lastActivityAt = Date.now();
            if (!(game.disconnectedSessions instanceof Map)) {
                game.disconnectedSessions = new Map();
            }

            const existingGrace = game.disconnectedSessions.get(sid);
            if (existingGrace && existingGrace.timer) {
                clearTimeout(existingGrace.timer);
            }

            const oldSocketId = socket.id;
            const timer = setTimeout(() => {
                const liveGame = games[roomID];
                if (!liveGame || !(liveGame.disconnectedSessions instanceof Map)) return;
                const entry = liveGame.disconnectedSessions.get(sid);
                if (!entry || entry.oldSocketId !== oldSocketId) return;
                liveGame.disconnectedSessions.delete(sid);
                Disconnect.finalizePlayerRemoval(io, roomID, oldSocketId, entry.player);
            }, RECONNECT_GRACE_MS);

            if (typeof timer.unref === 'function') timer.unref();

            game.disconnectedSessions.set(sid, {
                oldSocketId,
                sessionId: sid,
                player: departing,
                expiresAt: Date.now() + RECONNECT_GRACE_MS,
                timer,
            });
            getSharedRoomsService().markMemberDisconnected(roomID, sid, RECONNECT_GRACE_MS).catch((err) => {
                console.error('[D1 Disconnect Grace]', err);
            });
            return;
        }

        if (sid && game.disconnectedSessions instanceof Map) {
            const entry = game.disconnectedSessions.get(sid);
            if (entry && entry.timer) clearTimeout(entry.timer);
            game.disconnectedSessions.delete(sid);
        }

        Disconnect.finalizePlayerRemoval(io, roomID, socket.id, departing);
    }
}

Disconnect.RECONNECT_GRACE_MS = RECONNECT_GRACE_MS;

module.exports = Disconnect;
