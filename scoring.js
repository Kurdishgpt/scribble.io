const { readFileSync } = require('fs');
const path = require('path');

const DEFAULT_ROUNDS = 3;
const DEFAULT_DRAW_TIME_SEC = 80;
const WORD_PICK_TIME_SEC = 15;
const TURN_END_TIME_SEC = 5;
const FIRST_GUESS_BONUS = 50;
const BASE_GUESS_POINTS = 50;
const TIME_GUESS_POINTS = 250;
const DRAWER_POINTS_PER_GUESS = 5;
const VALID_ANIMAL_AVATARS = [
    'bear',
    'panda',
    'fox',
    'cat',
    'dog',
    'rabbit',
    'lion',
    'tiger',
    'wolf',
    'monkey',
    'penguin',
    'koala',
    'elephant',
    'deer',
    'frog',
    'owl',
    'duck',
    'hamster',
    'raccoon',
    'giraffe',
];
const VALID_ANIMAL_AVATAR_SET = new Set(VALID_ANIMAL_AVATARS);
const DEFAULT_AVATAR = 'images/avatars/bear.svg';

const SUPPORTED_ANSWER_LANGUAGES = ['kurdish', 'english'];

const HAS_ARABIC_OR_KURDISH_SCRIPT_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const HAS_LATIN_LETTER_RE = /[A-Za-z\u00C0-\u024F]/;
const ENGLISH_ANSWER_ALLOWED_RE = /^[A-Za-z0-9\s'-]+$/;
const KURDISH_SORANI_LETTER_RE = /[\u0621-\u064A\u067E\u0686\u0695\u0698\u06A4\u06A9\u06AF\u06B5\u06C6\u06CC\u06CE\u06D5\u06BE]/;
const KURDISH_SORANI_ALLOWED_RE = /^[\u0621-\u064A\u067E\u0686\u0695\u0698\u06A4\u06A9\u06AF\u06B5\u06C6\u06CC\u06CE\u06D5\u06BE\u200C\s-]+$/;

function normalizeAnswerLanguage(language) {
    if (typeof language === 'string' && language.trim().toLowerCase() === 'english') {
        return 'english';
    }
    return 'kurdish';
}

function foldLatinDiacritics(text) {
    return text.replace(/[\u00C0-\u024F]/g, (ch) =>
        ch.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
}

/**
 * Normalize Kurdish (Sorani) and Arabic keyboard variants and collapse whitespace.
 * - Arabic Yeh (ي U+064A) & Alef Maksura (ى U+0649) -> Kurdish Yeh (ی U+06CC)
 * - Arabic Kaf (ك U+0643) -> Kurdish Kaf (ک U+06A9)
 * - Kurdish Doachashmee Heh (ھ U+06BE) -> Heh (ه U+0647) (keeps vowel ە U+06D5 distinct)
 * - Folds Latin accented characters (e.g. Café -> Cafe) without decomposing Arabic/Kurdish script.
 * - Strips invisible marks / tatweel and collapses repeated spaces.
 */
function normalizeText(text) {
    if (typeof text !== 'string') return '';
    return foldLatinDiacritics(
        text
            .replace(/[\u064A\u0649]/g, '\u06CC')
            .replace(/\u0643/g, '\u06A9')
            .replace(/\u06BE/g, '\u0647')
            .replace(/[\u0640\u200B\uFEFF]/g, ''),
    )
        .trim()
        .replace(/\s+/g, ' ')
        .toLowerCase();
}

/**
 * Strictly enforce the two supported answer languages:
 * - 'english': Latin alphabet only (rejects Arabic/Kurdish script and non-Latin text)
 * - 'kurdish': Kurdish Central Sorani Arabic script only (rejects English & Latin transliteration)
 */
function isValidAnswerForLanguage(text, language) {
    const normalized = normalizeText(text);
    if (!normalized) return false;
    const lang = normalizeAnswerLanguage(language);

    if (lang === 'english') {
        if (HAS_ARABIC_OR_KURDISH_SCRIPT_RE.test(normalized)) return false;
        if (!HAS_LATIN_LETTER_RE.test(normalized)) return false;
        return ENGLISH_ANSWER_ALLOWED_RE.test(normalized);
    }

    if (HAS_LATIN_LETTER_RE.test(normalized)) return false;
    if (!KURDISH_SORANI_LETTER_RE.test(normalized)) return false;
    return KURDISH_SORANI_ALLOWED_RE.test(normalized);
}

/**
 * Only accept English (Latin alphabet) or Kurdish Central Sorani (Arabic script).
 */
function isSupportedAnswerScript(text) {
    return isValidAnswerForLanguage(text, 'english') || isValidAnswerForLanguage(text, 'kurdish');
}

const BILINGUAL_EQUIVALENTS = new Map();

function registerBilingualPair(wordA, wordB) {
    const normA = normalizeText(wordA);
    const normB = normalizeText(wordB);
    if (!normA || !normB) return;

    if (!BILINGUAL_EQUIVALENTS.has(normA)) BILINGUAL_EQUIVALENTS.set(normA, new Set([normA]));
    if (!BILINGUAL_EQUIVALENTS.has(normB)) BILINGUAL_EQUIVALENTS.set(normB, new Set([normB]));

    BILINGUAL_EQUIVALENTS.get(normA).add(normB);
    BILINGUAL_EQUIVALENTS.get(normB).add(normA);
}

(function loadBilingualDictionary() {
    try {
        const raw = JSON.parse(
            readFileSync(path.join(__dirname, 'bilingualDictionary.json'), 'utf8'),
        );
        if (raw && typeof raw.englishToKurdish === 'object') {
            Object.entries(raw.englishToKurdish).forEach(([enKey, kuList]) => {
                (Array.isArray(kuList) ? kuList : [kuList]).forEach((kuWord) => {
                    registerBilingualPair(enKey, kuWord);
                });
            });
        }
        if (raw && typeof raw.kurdishToEnglish === 'object') {
            Object.entries(raw.kurdishToEnglish).forEach(([kuKey, enList]) => {
                (Array.isArray(enList) ? enList : [enList]).forEach((enWord) => {
                    registerBilingualPair(kuKey, enWord);
                });
            });
        }
    } catch (err) {
        console.error('[BilingualDictionary Load Error]', err);
    }
}());

/**
 * Return all normalized accepted answers for a secret word (the word itself
 * plus its mapped English/Kurdish Sorani equivalent from bilingualDictionary.json).
 */
function getAcceptedAnswers(secretWord) {
    const normalizedSecret = normalizeText(secretWord);
    if (!normalizedSecret) return [];
    const mapped = BILINGUAL_EQUIVALENTS.get(normalizedSecret);
    if (!mapped) return [normalizedSecret];
    return Array.from(mapped);
}

function isExactGuess(guess, secretWord) {
    if (!isSupportedAnswerScript(guess)) return false;
    const normalizedGuess = normalizeText(guess);
    const accepted = getAcceptedAnswers(secretWord);
    if (accepted.length === 0) return false;
    return accepted.includes(normalizedGuess);
}

function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Detect if a message contains the secret word or its bilingual equivalent as an exact match
 * or standalone phrase/token so the answer is never leaked in chat.
 */
function containsSecretWord(message, secretWord) {
    const normalizedMsg = normalizeText(message);
    if (!normalizedMsg) return false;
    const accepted = getAcceptedAnswers(secretWord);
    if (accepted.length === 0) return false;
    return accepted.some((term) => {
        if (normalizedMsg === term) return true;
        const pattern = new RegExp(`(^|[\\s.,!?;:،؛؟()\\[\\]"'«»\\-_])${escapeRegExp(term)}($|[\\s.,!?;:،؛؟()\\[\\]"'«»\\-_])`, 'u');
        return pattern.test(normalizedMsg);
    });
}

/**
 * Correct guess: 50 + 250 * (timeLeft / totalTime), rounded.
 * First correct guess: +50 extra.
 */
function calculateGuessPoints(timeLeftSec, totalTimeSec = DEFAULT_DRAW_TIME_SEC, isFirstGuess = false) {
    const safeTotal = Number(totalTimeSec) > 0 ? Number(totalTimeSec) : DEFAULT_DRAW_TIME_SEC;
    const clampedLeft = Math.max(0, Math.min(safeTotal, Number(timeLeftSec) || 0));
    const base = Math.round(BASE_GUESS_POINTS + TIME_GUESS_POINTS * (clampedLeft / safeTotal));
    const bonus = isFirstGuess ? FIRST_GUESS_BONUS : 0;
    return {
        base,
        bonus,
        total: base + bonus,
    };
}

/**
 * Drawer earns +5 points for every unique player who correctly guesses the secret word.
 * Accepts either a count of unique correct guesses or an array of guesser turn points.
 */
function calculateDrawerPoints(correctGuessCountOrPoints) {
    if (typeof correctGuessCountOrPoints === 'number') {
        const count = Number.isFinite(correctGuessCountOrPoints)
            ? Math.max(0, Math.floor(correctGuessCountOrPoints))
            : 0;
        return count * DRAWER_POINTS_PER_GUESS;
    }
    if (!Array.isArray(correctGuessCountOrPoints) || correctGuessCountOrPoints.length === 0) {
        return 0;
    }
    const correctCount = correctGuessCountOrPoints.reduce(
        (acc, pts) => acc + (Number(pts) > 0 ? 1 : 0),
        0,
    );
    return correctCount * DRAWER_POINTS_PER_GUESS;
}

function sortScoreboard(players) {
    return [...players].sort((a, b) => {
        if ((b.score || 0) !== (a.score || 0)) return (b.score || 0) - (a.score || 0);
        if ((b.turnPoints || 0) !== (a.turnPoints || 0)) return (b.turnPoints || 0) - (a.turnPoints || 0);
        if ((a.joinedAt || 0) !== (b.joinedAt || 0)) return (a.joinedAt || 0) - (b.joinedAt || 0);
        return String(a.name || '').localeCompare(String(b.name || ''));
    });
}

function getTopThree(players) {
    return sortScoreboard(players)
        .slice(0, 3)
        .map((player, index) => ({
            ...player,
            rank: index + 1,
        }));
}

function sanitizePlayerName(name) {
    if (typeof name !== 'string') return '';
    return name.trim().replace(/\s+/g, ' ').slice(0, 24);
}

function sanitizeAvatar(url) {
    if (typeof url !== 'string') return DEFAULT_AVATAR;
    const trimmed = url.trim();
    const animalMatch = trimmed.match(/^\/?images\/avatars\/([a-z0-9-]+)\.svg(?:\?.*)?$/i);
    if (animalMatch) {
        const animalId = animalMatch[1].toLowerCase();
        if (VALID_ANIMAL_AVATAR_SET.has(animalId)) {
            return `images/avatars/${animalId}.svg`;
        }
    }
    if (/^https:\/\/api\.dicebear\.com\/[a-zA-Z0-9._\-/?=&%]+$/.test(trimmed)) {
        return trimmed;
    }
    return DEFAULT_AVATAR;
}

module.exports = {
    DEFAULT_ROUNDS,
    DEFAULT_DRAW_TIME_SEC,
    WORD_PICK_TIME_SEC,
    TURN_END_TIME_SEC,
    FIRST_GUESS_BONUS,
    BASE_GUESS_POINTS,
    TIME_GUESS_POINTS,
    DRAWER_POINTS_PER_GUESS,
    VALID_ANIMAL_AVATARS,
    DEFAULT_AVATAR,
    SUPPORTED_ANSWER_LANGUAGES,
    normalizeAnswerLanguage,
    isValidAnswerForLanguage,
    isSupportedAnswerScript,
    getAcceptedAnswers,
    normalizeText,
    isExactGuess,
    containsSecretWord,
    calculateGuessPoints,
    calculateDrawerPoints,
    sortScoreboard,
    getTopThree,
    sanitizePlayerName,
    sanitizeAvatar,
};
