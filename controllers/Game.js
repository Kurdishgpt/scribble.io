/* global games */
const leven = require('leven');
const {
    normalizeText,
    normalizeAnswerLanguage,
    isValidAnswerForLanguage,
    getAcceptedAnswers,
    isExactGuess,
    containsSecretWord,
    calculateGuessPoints,
    getTopThree,
} = require('../scoring');
const {
    maskWord,
    buildHintSchedule,
    get3Words,
    formatScoreboard,
    recalculateDrawerScore,
    clearRoomTimers,
    getGraphemeCount,
} = require('./helpers');
const { getSharedRoomsService } = require('../db/roomsService');

class Game {
    constructor(io, socket) {
        this.io = io;
        this.socket = socket;
    }

    _waitPhase(game, roomID, durationMs, phaseName, onSecondTick) {
        const { io } = this;
        clearRoomTimers(game);

        return new Promise((resolve) => {
            let settled = false;
            const totalSec = Math.max(1, Math.round(durationMs / 1000));
            game.turnStartTime = Date.now();
            game.turnEndsAt = game.turnStartTime + durationMs;

            const finish = (payload) => {
                if (settled) return;
                settled = true;
                clearRoomTimers(game);
                if (game.phaseResolver === finish) {
                    game.phaseResolver = null;
                }
                resolve(payload);
            };

            game.phaseResolver = finish;

            // Immediate authoritative tick
            io.to(roomID).emit('timerTick', {
                timeLeft: totalSec,
                total: totalSec,
                phase: phaseName,
            });

            game.timers.tick = setInterval(() => {
                if (!games[roomID] || settled) {
                    clearRoomTimers(game);
                    return;
                }
                const remainingSec = Math.max(0, Math.ceil((game.turnEndsAt - Date.now()) / 1000));
                io.to(roomID).emit('timerTick', {
                    timeLeft: remainingSec,
                    total: totalSec,
                    phase: phaseName,
                });
                if (typeof onSecondTick === 'function') {
                    onSecondTick(remainingSec);
                }
            }, 1000);

            game.timers.phase = setTimeout(() => {
                finish({ reason: 'timeUp' });
            }, durationMs);
        });
    }

    _resetPlayersForNewGame(game) {
        game.players.forEach((player) => {
            player.score = 0;
            player.turnPoints = 0;
            player.hasGuessed = false;
            player.isFirstGuesser = false;
        });
        game.drawnThisRound = new Set();
        game.guessedPlayers = new Set();
        game.creditedGuessers = new Set();
        game.turnGuesserRewards = new Map();
        game.firstGuesserId = null;
        game.currentRound = 0;
        game.drawer = null;
        game.drawerBaseScore = 0;
        game.pendingChoices = null;
        game.currentWord = '';
        game.maskedWord = '';
        game.usedWords = new Set();
        game.hintSchedule = [];
        game.strokes = [];
        game.undoneStrokeIds = new Set();
        game.lastRoundEnd = null;
        game.lastEndSnapshot = null;
        game.inLobbyPlayers = new Set();
        game.lastEndReason = 'completed';
    }

    async startRoomGame(roomID) {
        const { io } = this;
        const game = games[roomID];
        if (!game) return false;
        if ((game.phase !== 'lobby' && game.phase !== 'ended') || game.started || game.startingLock) return false;
        if (game.players.size < 2) return false;

        game.startingLock = true;
        getSharedRoomsService().updateRoomStatus(roomID, 'STARTING').catch((err) => {
            console.error('[D1 Game STARTING]', err);
        });
        const isRematch = Boolean(game.hasCompletedGame);
        clearRoomTimers(game);
        io.to(roomID).emit('autoStartCountdown', {
            active: false,
            secondsLeft: 0,
            minPlayers: game.minPlayers || 2,
            playerCount: game.players.size,
        });

        game.started = true;
        game.phase = 'choosing';
        game.lastActivityAt = Date.now();
        game.gameSessionId += 1;
        const sessionId = game.gameSessionId;
        this._resetPlayersForNewGame(game);
        getSharedRoomsService().updateRoomStatus(roomID, 'PLAYING').catch((err) => {
            console.error('[D1 Game PLAYING]', err);
        });

        // Update waiting public searchers and live room discovery browsers immediately
        if (game.isPublic) {
            const Room = require('./Rooms');
            Room.notifyQueueCounts(io);
            Room.broadcastPublicRooms(io).catch(() => {});
        }

        const scoreboard = formatScoreboard(game);
        io.to(roomID).emit('startGame', {
            roomID,
            players: scoreboard,
            round: { current: 1, total: game.rounds },
            isRematch,
            language: normalizeAnswerLanguage(game.language),
        });

        if (isRematch) {
            io.to(roomID).emit('systemMessage', {
                message: 'یارییەکی نوێ دەستی پێکرد! هەموو خاڵەکان سفر کرانەوە.',
            });
        }

        game.startingLock = false;
        try {
            await this._runGameLoop(roomID, sessionId);
        } catch (err) {
            console.error('[GameLoop Error]', err);
            const liveGame = games[roomID];
            if (liveGame && liveGame.gameSessionId === sessionId && liveGame.phase !== 'ended') {
                this.endGame(roomID, 'completed');
            }
        }
        return true;
    }

    async startGame() {
        const { socket } = this;
        const roomID = socket.roomID;
        const game = games[roomID];
        if (!game) return;
        // Security & idempotency: only room owner can start when not mid-match, minimum 2 players
        if (game.ownerId !== socket.id) return;
        if ((game.phase !== 'lobby' && game.phase !== 'ended') || game.started) return;
        if (game.players.size < 2) {
            socket.emit('roomError', { message: 'لانیکەم ٢ یاریزان پێویستە بۆ دەستپێکردنی یاری!' });
            return;
        }

        await this.startRoomGame(roomID);
    }

    async playAgain() {
        const { socket } = this;
        const roomID = socket.roomID;
        const game = games[roomID];
        if (!game || !game.players.has(socket.id)) return;
        // Security: only room host may start another match inside the shared room
        if (game.ownerId !== socket.id) return;
        if ((game.phase !== 'lobby' && game.phase !== 'ended') || game.started) return;

        if (game.players.size < 2) {
            socket.emit('roomError', {
                message: 'لانیکەم ٢ یاریزان پێویستە بۆ دەستپێکردنەوەی یاری!',
            });
            return;
        }

        await this.startRoomGame(roomID);
    }

    async _runGameLoop(roomID, sessionId) {
        const { io } = this;
        const game = games[roomID];
        if (!game) return;

        for (let r = 1; r <= game.rounds; r++) {
            /* eslint-disable no-await-in-loop */
            if (!games[roomID] || game.gameSessionId !== sessionId) return;
            if (game.players.size < 2) {
                this.endGame(roomID, 'notEnoughPlayers');
                return;
            }

            game.currentRound = r;
            game.drawnThisRound = new Set();
            io.to(roomID).emit('updateRound', { current: r, total: game.rounds });

            // Dynamic loop so players who join late in this round still get a turn to draw
            while (true) {
                if (!games[roomID] || game.gameSessionId !== sessionId) return;
                if (game.players.size < 2) {
                    this.endGame(roomID, 'notEnoughPlayers');
                    return;
                }

                const nextDrawerId = game.turnOrder.find(
                    (pid) => game.players.has(pid) && !game.drawnThisRound.has(pid),
                );
                if (!nextDrawerId) break;

                game.drawnThisRound.add(nextDrawerId);
                await this._runTurn(roomID, sessionId, nextDrawerId);
            }
        }

        if (games[roomID] && game.gameSessionId === sessionId && game.phase !== 'ended') {
            this.endGame(roomID, 'completed');
        }
    }

    async _runTurn(roomID, sessionId, drawerId) {
        const { io } = this;
        const game = games[roomID];
        if (!game || game.gameSessionId !== sessionId) return;

        const drawerRecord = game.players.get(drawerId);
        const drawerSocket = io.of('/').sockets.get(drawerId);
        if (!drawerRecord || !drawerSocket) return;

        // Reset per-turn state for all players
        game.players.forEach((p) => {
            p.hasGuessed = false;
            p.turnPoints = 0;
            p.isFirstGuesser = false;
        });
        game.guessedPlayers = new Set();
        game.creditedGuessers = new Set();
        game.turnGuesserRewards = new Map();
        game.firstGuesserId = null;
        game.drawer = drawerId;
        game.drawerBaseScore = drawerRecord.score || 0;
        game.currentWord = '';
        game.maskedWord = '';
        game.hintSchedule = [];
        game.strokes = [];
        game.undoneStrokeIds = new Set();
        game.lastRoundEnd = null;

        // Ensure canvas is locked & clear at start of turn
        io.to(roomID).emit('disableCanvas');
        io.to(roomID).emit('clearCanvas');
        io.to(roomID).emit('updateScoreboard', { players: formatScoreboard(game) });

        // ── PHASE 1: CHOOSING WORD (15s server timer) ──────────────────────
        game.phase = 'choosing';
        const turnLang = normalizeAnswerLanguage(game.language);
        let choices = get3Words(roomID);
        if (!Array.isArray(choices) || choices.length === 0) {
            choices = turnLang === 'english' ? ['Apple', 'House', 'Tree'] : ['سێو', 'خانوو', 'دار'];
        }
        game.pendingChoices = choices;

        // Send secret choices ONLY to the drawer
        io.to(drawerId).emit('chooseWord', {
            words: choices,
            pickTime: game.pickTime,
            language: turnLang,
        });
        drawerSocket.to(roomID).emit('choosing', {
            name: drawerRecord.name,
            drawerId,
            pickTime: game.pickTime,
            language: turnLang,
        });

        const pickOutcome = await this._waitPhase(game, roomID, game.pickTime, 'choosing');
        if (!games[roomID] || game.gameSessionId !== sessionId) return;

        if (pickOutcome.reason === 'notEnoughPlayers' || pickOutcome.reason === 'roomEmpty') {
            return;
        }
        if (pickOutcome.reason === 'drawerLeft' || !game.players.has(game.drawer)) {
            game.pendingChoices = null;
            game.drawer = null;
            io.to(roomID).emit('systemMessage', {
                message: `وێنەکێش (${drawerRecord.name}) ژوورەکەی جێهێشت — نۆرەکە تەواو بوو.`,
            });
            return;
        }

        const liveDrawerId = game.drawer;
        const liveDrawerRecord = game.players.get(liveDrawerId) || drawerRecord;
        const autoPicked = pickOutcome.reason === 'timeUp' || !pickOutcome.word;
        const chosenWord = (autoPicked
            ? choices[Math.floor(Math.random() * choices.length)]
            : pickOutcome.word) || choices[0];
        game.pendingChoices = null;

        // ── PHASE 2: DRAWING (80s server timer) ────────────────────────────
        game.phase = 'drawing';
        game.currentWord = chosenWord;
        if (!(game.usedWords instanceof Set)) {
            game.usedWords = new Set();
        }
        game.usedWords.add(chosenWord);
        game.maskedWord = maskWord(chosenWord);
        const drawTimeSec = Math.round(game.time / 1000);
        game.hintSchedule = buildHintSchedule(chosenWord, game.hints, drawTimeSec);

        // Reveal secret word ONLY to the drawer; everyone else gets underscores
        io.to(liveDrawerId).emit('wordSelected', {
            word: chosenWord,
            autoPicked,
            language: turnLang,
        });
        const liveDrawerSocket = io.of('/').sockets.get(liveDrawerId);
        if (liveDrawerSocket) {
            liveDrawerSocket.to(roomID).emit('hideWord', {
                word: game.maskedWord,
                drawerName: liveDrawerRecord.name,
                drawerId: liveDrawerId,
                language: turnLang,
            });
        } else {
            io.to(roomID).emit('hideWord', {
                word: game.maskedWord,
                drawerName: liveDrawerRecord.name,
                drawerId: liveDrawerId,
                language: turnLang,
            });
        }

        io.to(roomID).emit('startTimer', {
            time: game.time,
            phase: 'drawing',
        });

        const drawOutcome = await this._waitPhase(game, roomID, game.time, 'drawing', (remainingSec) => {
            // Reveal next hint server-side when its reveal time is reached
            while (game.hintSchedule.length > 0 && remainingSec <= game.hintSchedule[0].revealAtSec) {
                const nextHint = game.hintSchedule.shift();
                game.maskedWord = nextHint.word;
                const dSock = io.of('/').sockets.get(game.drawer);
                if (dSock) {
                    dSock.to(roomID).emit('hintUpdate', { word: game.maskedWord });
                } else {
                    io.to(roomID).emit('hintUpdate', { word: game.maskedWord });
                }
            }
        });

        if (!games[roomID] || game.gameSessionId !== sessionId) return;

        // Immediately lock canvas for everyone
        io.to(roomID).emit('disableCanvas');

        if (drawOutcome.reason === 'notEnoughPlayers' || drawOutcome.reason === 'roomEmpty') {
            return;
        }

        // Final exact drawer score recalculation before showing results
        recalculateDrawerScore(game);
        const updatedScoreboard = formatScoreboard(game);
        io.to(roomID).emit('updateScoreboard', { players: updatedScoreboard });

        // ── PHASE 3: ROUND-END RESULTS OVERLAY (5s server timer) ───────────
        game.phase = 'roundEnd';
        const finalDrawerId = game.drawer || liveDrawerId;
        const finalDrawerRecord = game.players.get(finalDrawerId) || liveDrawerRecord;
        const results = updatedScoreboard.map((p) => ({
            id: p.id,
            name: p.name,
            avatar: p.avatar,
            rank: p.rank,
            totalScore: p.score,
            gained: p.turnPoints,
            isDrawer: p.id === finalDrawerId,
            isFirstGuesser: p.isFirstGuesser,
            hasGuessed: p.hasGuessed,
        }));

        const roundEndData = {
            word: chosenWord,
            reason: drawOutcome.reason || 'timeUp',
            drawerName: finalDrawerRecord.name,
            results,
            duration: game.resultsTime,
        };
        game.lastRoundEnd = roundEndData;

        // Safe to reveal the word now that the turn has ended
        io.to(roomID).emit('roundEnd', roundEndData);

        const resOutcome = await this._waitPhase(game, roomID, game.resultsTime, 'roundEnd');
        if (!games[roomID] || game.gameSessionId !== sessionId) return;
        if (resOutcome.reason === 'notEnoughPlayers' || resOutcome.reason === 'roomEmpty') return;

        game.lastRoundEnd = null;
        game.currentWord = '';
        game.maskedWord = '';
        game.hintSchedule = [];
        game.strokes = [];
        game.undoneStrokeIds = new Set();
        game.drawer = null;
        io.to(roomID).emit('clearCanvas');
    }

    handleChooseWord(data) {
        const { socket } = this;
        const game = games[socket.roomID];
        if (!game) return;
        // Security: only the current drawer during 'choosing' may pick one of the 3 offered words
        if (game.phase !== 'choosing' || game.drawer !== socket.id) return;
        if (!data || typeof data.word !== 'string') return;
        if (!Array.isArray(game.pendingChoices) || !game.pendingChoices.includes(data.word)) return;

        if (game.phaseResolver) {
            const resolve = game.phaseResolver;
            game.phaseResolver = null;
            resolve({ reason: 'picked', word: data.word });
        }
    }

    onMessage(data) {
        const { io, socket } = this;
        const roomID = socket.roomID;
        const game = games[roomID];
        if (!roomID || !game) return;

        const player = game.players.get(socket.id);
        if (!player) return;
        if (!data || typeof data.message !== 'string') return;

        const rawMessage = data.message.trim().replace(/\s+/g, ' ').slice(0, 120);
        if (!rawMessage) return;

        // Prevent drawer from leaking one of the 3 candidate words during choosing
        if (game.phase === 'choosing' && game.drawer === socket.id && Array.isArray(game.pendingChoices)) {
            const leaksChoice = game.pendingChoices.some((w) => containsSecretWord(rawMessage, w));
            if (leaksChoice) {
                socket.emit('systemNotice', { message: 'ناتوانیت وشە هەڵبژێردراوەکان لە چات بنووسیت!' });
                return;
            }
        }

        // During active drawing, evaluate guesses strictly server-side (accepting English & Kurdish Sorani equivalents)
        if (game.phase === 'drawing' && game.currentWord) {
            const isDrawer = game.drawer === socket.id;
            const guesserKey = player.sessionId ? `sid:${player.sessionId}` : `pid:${socket.id}`;
            if (!(game.guessedPlayers instanceof Set)) game.guessedPlayers = new Set();
            if (!(game.creditedGuessers instanceof Set)) game.creditedGuessers = new Set();
            if (!(game.turnGuesserRewards instanceof Map)) game.turnGuesserRewards = new Map();

            const alreadyGuessed = Boolean(
                player.hasGuessed
                || game.guessedPlayers.has(socket.id)
                || game.creditedGuessers.has(guesserKey),
            );

            // 1) Exact match (checks secret word and its bilingual English/Kurdish Sorani equivalent)
            if (isExactGuess(rawMessage, game.currentWord)) {
                if (isDrawer) {
                    socket.emit('systemNotice', { message: 'ناتوانیت وشەکە لە چات بنووسیت!' });
                    return;
                }
                if (alreadyGuessed) {
                    socket.emit('systemNotice', { message: 'تۆ پێشتر وشەکەت دۆزییەوە — ئاشکرای مەکە!' });
                    return;
                }

                // Award points once per unique player per turn based on server clock
                game.guessedPlayers.add(socket.id);
                game.creditedGuessers.add(guesserKey);
                const timeLeftSec = Math.max(0, (game.turnEndsAt - Date.now()) / 1000);
                const totalTimeSec = game.time / 1000;
                const isFirst = game.firstGuesserId === null;
                if (isFirst) game.firstGuesserId = socket.id;

                const { base, bonus, total: gained } = calculateGuessPoints(
                    timeLeftSec,
                    totalTimeSec,
                    isFirst,
                );

                player.score += gained;
                player.turnPoints = gained;
                player.hasGuessed = true;
                player.isFirstGuesser = isFirst;
                game.turnGuesserRewards.set(guesserKey, {
                    turnPoints: gained,
                    isFirstGuesser: isFirst,
                });

                const drawerTurnPoints = recalculateDrawerScore(game);

                // NEVER broadcast the secret word text to other players!
                socket.emit('correctGuess', {
                    id: socket.id,
                    name: player.name,
                    points: gained,
                    basePoints: base,
                    bonusPoints: bonus,
                    isFirst,
                    isSelf: true,
                    message: isFirst
                        ? `تۆ وشەکەت دۆزییەوە! (+${gained} خاڵ • یەکەم کەس +${bonus})`
                        : `تۆ وشەکەت دۆزییەوە! (+${gained} خاڵ)`,
                });

                socket.broadcast.to(roomID).emit('correctGuess', {
                    id: socket.id,
                    name: player.name,
                    points: gained,
                    basePoints: base,
                    bonusPoints: bonus,
                    isFirst,
                    isSelf: false,
                    message: isFirst
                        ? `${player.name} یەکەم کەس بوو وشەکەی دۆزییەوە! (+${gained} خاڵ)`
                        : `${player.name} وشەکەی دۆزییەوە! (+${gained} خاڵ)`,
                });

                io.to(roomID).emit('updateScoreboard', {
                    players: formatScoreboard(game),
                    scorePop: {
                        playerID: socket.id,
                        points: gained,
                        isFirst,
                        drawerID: game.drawer,
                        drawerTurnPoints,
                    },
                });

                // End turn if every active non-drawer player has guessed
                const allGuessed = Array.from(game.players.keys())
                    .filter((pid) => pid !== game.drawer)
                    .every((pid) => game.guessedPlayers.has(pid));

                if (allGuessed && game.phaseResolver) {
                    const resolve = game.phaseResolver;
                    game.phaseResolver = null;
                    resolve({ reason: 'allGuessed' });
                }
                return;
            }

            // 2) Message contains the secret word inside a longer phrase -> block so it never leaks!
            if (containsSecretWord(rawMessage, game.currentWord)) {
                if (isDrawer) {
                    socket.emit('systemNotice', { message: 'ناتوانیت وشەکە لە چات بنووسیت!' });
                } else if (alreadyGuessed) {
                    socket.emit('systemNotice', { message: 'تۆ پێشتر وشەکەت دۆزییەوە — ئاشکرای مەکە!' });
                } else {
                    socket.emit('systemNotice', { message: 'وەڵامەکە تێدایە! تەنها وشەکە بە تەنیا بنووسە.' });
                }
                return;
            }

            // 3) Check close guess (only notify unguessed non-drawer privately)
            io.to(roomID).emit('message', { name: player.name, message: rawMessage });

            if (!isDrawer && !alreadyGuessed) {
                const guessLang = isValidAnswerForLanguage(rawMessage, 'english')
                    ? 'english'
                    : (isValidAnswerForLanguage(rawMessage, 'kurdish') ? 'kurdish' : null);
                const normGuess = normalizeText(rawMessage);
                if (guessLang && normGuess) {
                    const sameScriptAnswers = getAcceptedAnswers(game.currentWord)
                        .filter((ans) => isValidAnswerForLanguage(ans, guessLang));
                    const isClose = sameScriptAnswers.some((ans) => {
                        const dist = leven(normGuess, ans);
                        const wordLen = getGraphemeCount(ans);
                        return (wordLen >= 3 && dist === 1) || (wordLen >= 5 && dist === 2);
                    });
                    if (isClose) {
                        socket.emit('closeGuess', { message: 'زۆر نزیک بوویت!' });
                    }
                }
            }
            return;
        }

        // Outside drawing phase: normal room chat
        io.to(roomID).emit('message', { name: player.name, message: rawMessage });
    }

    async getPlayers() {
        const { io, socket } = this;
        const game = games[socket.roomID];
        if (!game) return;
        io.to(socket.roomID).emit('updateScoreboard', { players: formatScoreboard(game) });
    }

    endGame(roomID, reason = 'completed') {
        const { io } = this;
        const game = games[roomID];
        if (!game || game.phase === 'ended') return;

        clearRoomTimers(game);
        game.gameSessionId += 1;
        game.phase = 'ended';
        game.started = false;
        if (game.phaseResolver) {
            const resolve = game.phaseResolver;
            game.phaseResolver = null;
            resolve({ reason });
        }
        game.hasCompletedGame = true;
        game.inLobbyPlayers = new Set();
        game.lastActivityAt = Date.now();
        getSharedRoomsService().updateRoomStatus(roomID, 'FINISHED').catch((err) => {
            console.error('[D1 Game FINISHED]', err);
        });
        if (game.isPublic) {
            const Room = require('./Rooms');
            Room.broadcastPublicRooms(io).catch(() => {});
        }
        game.drawer = null;
        game.pendingChoices = null;
        game.currentWord = '';
        game.maskedWord = '';
        game.hintSchedule = [];
        game.creditedGuessers = new Set();
        game.turnGuesserRewards = new Map();
        game.strokes = [];
        game.undoneStrokeIds = new Set();
        game.lastRoundEnd = null;
        game.lastEndReason = reason;

        // Freeze authoritative final standings so staggered lobby returns never erase results
        const standings = formatScoreboard(game).map((p) => ({
            ...p,
            isOwner: p.id === game.ownerId,
        }));
        const topThree = getTopThree(standings);
        game.lastEndSnapshot = {
            roomID,
            reason,
            rounds: game.rounds,
            standings,
            topThree,
            completedAt: Date.now(),
        };

        io.to(roomID).emit('disableCanvas');
        io.to(roomID).emit('clearCanvas');
        io.to(roomID).emit('endGame', {
            roomID,
            reason,
            rounds: game.rounds,
            ownerId: game.ownerId,
            isPublic: Boolean(game.isPublic),
            standings,
            topThree,
            connectedIds: Array.from(game.players.keys()),
            inLobbyIds: [],
            inLobbyCount: 0,
            playerCount: game.players.size,
            canPlayAgain: game.players.size >= 2,
        });
    }
}

module.exports = Game;
