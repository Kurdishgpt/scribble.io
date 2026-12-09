/* global games */
const Chance = require('chance');
const GraphemeSplitter = require('grapheme-splitter');
const {
    sortScoreboard,
    calculateDrawerPoints,
    normalizeAnswerLanguage,
    isValidAnswerForLanguage,
} = require('../scoring');
const { getWordsForCategories } = require('./wordCategories');

const chance = new Chance();
const splitter = new GraphemeSplitter();

function maskWord(word) {
    if (typeof word !== 'string' || !word) return '';
    return splitter
        .splitGraphemes(word)
        .map((char) => (char !== ' ' ? '_' : ' '))
        .join('');
}

/**
 * Build a server-only hint reveal schedule so future letters are never sent
 * to guesser browsers before their reveal time.
 */
function buildHintSchedule(word, hintsCount, drawTimeSec) {
    if (typeof word !== 'string' || !word) return [];
    const count = Math.max(0, Math.min(3, Number(hintsCount) || 0));
    if (count === 0) return [];

    const graphemes = splitter.splitGraphemes(word);
    const revealIndices = [];
    for (let i = 0; i < graphemes.length; i++) {
        if (graphemes[i] !== ' ') revealIndices.push(i);
    }

    // Never reveal the entire word via hints (leave at least 1 hidden letter)
    const maxReveals = Math.max(0, Math.min(count, revealIndices.length - 1));
    if (maxReveals === 0) return [];

    const pickedIndices = chance.pickset(revealIndices, maxReveals);
    const currentMask = graphemes.map((char) => (char !== ' ' ? '_' : ' '));
    const startRevealSec = Math.floor(drawTimeSec / 2);
    const interval = Math.max(1, Math.floor(startRevealSec / (maxReveals + 1)));

    return pickedIndices.map((pos, idx) => {
        currentMask[pos] = graphemes[pos];
        return {
            revealAtSec: Math.max(5, startRevealSec - idx * interval),
            word: currentMask.join(''),
        };
    });
}

function pickNonRepeatingFromPool(pool, usedSet, count) {
    if (!Array.isArray(pool) || pool.length === 0) return [];
    const target = Math.min(count, pool.length);
    const unused = pool.filter((w) => !usedSet.has(w));

    if (unused.length >= target) {
        return chance.pickset(unused, target);
    }

    if (unused.length === 0) {
        // Every word in the active category pool has been used: start a fresh cycle
        usedSet.clear();
        return chance.pickset(pool, target);
    }

    // 1 or 2 unused words remain: always include them and top up from previously used
    // words without clearing usedSet yet so remaining unused words stay prioritized.
    const chosen = unused.slice();
    const chosenSet = new Set(chosen);
    const refillPool = pool.filter((w) => !chosenSet.has(w));
    const needed = target - chosen.length;
    if (needed > 0 && refillPool.length > 0) {
        chosen.push(...chance.pickset(refillPool, Math.min(needed, refillPool.length)));
    }
    return chance.shuffle(chosen);
}

function get3Words(roomID) {
    const game = games[roomID];
    if (!game) return ['سێو', 'خانوو', 'دار'];

    const p = Math.max(0, Math.min(1, Number(game.probability) || 0));
    const wordCount = Number(game.wordCount) || 0;
    const difficulty = (game.difficulty || 'all').toLowerCase();
    const language = normalizeAnswerLanguage(game.language);

    if (!(game.usedWords instanceof Set)) {
        game.usedWords = new Set();
    }

    let baseList = getWordsForCategories(language, game.categories);
    if (!Array.isArray(baseList) || baseList.length === 0) {
        baseList = getWordsForCategories(language, ['all']);
    }
    if (!Array.isArray(baseList) || baseList.length === 0) {
        baseList = language === 'english' ? ['Apple', 'House', 'Tree'] : ['سێو', 'خانوو', 'دار'];
    }
    let availableWords = baseList;

    if (wordCount > 0) {
        const filtered = baseList.filter((w) => splitter.countGraphemes(w.trim()) === wordCount);
        if (filtered.length >= 3) availableWords = filtered;
    } else if (difficulty === 'easy') {
        const filtered = baseList.filter((w) => splitter.countGraphemes(w.trim()) <= 4);
        if (filtered.length >= 3) availableWords = filtered;
    } else if (difficulty === 'medium') {
        const filtered = baseList.filter((w) => {
            const len = splitter.countGraphemes(w.trim());
            return len >= 5 && len <= 6;
        });
        if (filtered.length >= 3) availableWords = filtered;
    } else if (difficulty === 'hard') {
        const filtered = baseList.filter((w) => splitter.countGraphemes(w.trim()) >= 7);
        if (filtered.length >= 3) availableWords = filtered;
    }

    const customWords = (Array.isArray(game.customWords) ? game.customWords : [])
        .filter((w) => isValidAnswerForLanguage(w, language));
    if (customWords.length < 3 || p <= 0) {
        const picked = pickNonRepeatingFromPool(availableWords, game.usedWords, 3);
        return picked.length > 0 ? picked : availableWords.slice(0, 3);
    }

    const unusedBase = availableWords.filter((w) => !game.usedWords.has(w));
    const unusedCustom = customWords.filter((w) => !game.usedWords.has(w));

    const combinedUnusedCount = new Set([...unusedBase, ...unusedCustom]).size;
    if (combinedUnusedCount < 3) {
        game.usedWords.clear();
    }

    const basePool = unusedBase.length > 0 ? unusedBase : availableWords;
    const customPool = unusedCustom.length > 0 ? unusedCustom : customWords;

    const pickedWords = new Set();
    let guard = 0;
    while (pickedWords.size < 3 && guard < 120) {
        guard++;
        const wordSet = chance.weighted([basePool, customPool], [1 - p, p]);
        if (Array.isArray(wordSet) && wordSet.length > 0) {
            pickedWords.add(chance.pickone(wordSet));
        }
    }
    if (pickedWords.size < 3) {
        const fallback = availableWords.filter((w) => !pickedWords.has(w));
        chance.pickset(fallback, Math.min(3 - pickedWords.size, fallback.length)).forEach((w) => {
            pickedWords.add(w);
        });
    }
    const result = Array.from(pickedWords);
    return result.length > 0 ? result : availableWords.slice(0, 3);
}

function getPlayersCount(roomID) {
    const game = games[roomID];
    if (!game || !game.players) return 0;
    return game.players.size;
}

function formatScoreboard(game) {
    if (!game || !game.players) return [];
    const list = Array.from(game.players.values()).map((p) => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        score: p.score,
        turnPoints: p.turnPoints,
        hasGuessed: p.hasGuessed,
        isFirstGuesser: p.isFirstGuesser,
        isDrawer: game.drawer === p.id,
        disconnected: Boolean(p.disconnected),
        joinedAt: p.joinedAt,
    }));
    return sortScoreboard(list).map(({ joinedAt, ...rest }, idx) => ({
        ...rest,
        rank: idx + 1,
    }));
}

/**
 * Recalculate the drawer's score for the active turn:
 * +5 points for every unique player who correctly guessed in this turn.
 */
function recalculateDrawerScore(game) {
    if (!game || !game.drawer || !game.players.has(game.drawer)) return 0;
    let uniqueCorrectCount = 0;
    if (game.creditedGuessers instanceof Set) {
        uniqueCorrectCount = game.creditedGuessers.size;
    } else {
        game.players.forEach((player, pid) => {
            if (pid !== game.drawer && (player.hasGuessed || (Number(player.turnPoints) || 0) > 0)) {
                uniqueCorrectCount += 1;
            }
        });
    }
    const drawerTurnPoints = calculateDrawerPoints(uniqueCorrectCount);
    const drawer = game.players.get(game.drawer);
    drawer.turnPoints = drawerTurnPoints;
    drawer.score = (game.drawerBaseScore || 0) + drawerTurnPoints;
    return drawerTurnPoints;
}

function clearRoomTimers(game) {
    if (!game || !game.timers) return;
    if (game.timers.tick) {
        clearInterval(game.timers.tick);
        game.timers.tick = null;
    }
    if (game.timers.phase) {
        clearTimeout(game.timers.phase);
        game.timers.phase = null;
    }
    if (game.timers.autoStart) {
        clearInterval(game.timers.autoStart);
        game.timers.autoStart = null;
    }
    game.autoStartEndsAt = null;
}

function clearReconnectTimers(game) {
    if (!game || !(game.disconnectedSessions instanceof Map)) return;
    game.disconnectedSessions.forEach((entry) => {
        if (entry && entry.timer) {
            clearTimeout(entry.timer);
            entry.timer = null;
        }
    });
    game.disconnectedSessions.clear();
}

function getGraphemeCount(text) {
    if (typeof text !== 'string' || !text) return 0;
    return splitter.countGraphemes(text);
}

module.exports = {
    maskWord,
    buildHintSchedule,
    get3Words,
    getPlayersCount,
    formatScoreboard,
    recalculateDrawerScore,
    clearRoomTimers,
    clearReconnectTimers,
    getGraphemeCount,
};
