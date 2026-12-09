const { readFileSync } = require('fs');
const path = require('path');

const words = JSON.parse(readFileSync(path.join(__dirname, '..', 'words.json'), 'utf-8'));
const rawCategories = JSON.parse(
    readFileSync(path.join(__dirname, '..', 'wordCategories.json'), 'utf-8'),
);

const ALL_CATEGORY_ID = 'all';
const CATEGORY_IDS = [
    'animals',
    'food',
    'objects',
    'nature',
    'body',
    'professions',
    'sports',
    'vehicles',
    'places',
    'science',
];

const VALID_CATEGORY_SET = new Set(CATEGORY_IDS);

// Precompute deduplicated per-language arrays preserving exact original spellings
const UNIQUE_WORDS_BY_CATEGORY = {};
CATEGORY_IDS.forEach((id) => {
    const entry = rawCategories[id] || { kurdish: [], english: [] };
    UNIQUE_WORDS_BY_CATEGORY[id] = {
        kurdish: Array.from(new Set(entry.kurdish)),
        english: Array.from(new Set(entry.english)),
    };
});

const ALL_UNIQUE_WORDS = {
    kurdish: Array.from(new Set(words.kurdish || [])),
    english: Array.from(new Set(words.english || [])),
};

const CATEGORY_META = [
    {
        id: ALL_CATEGORY_ID,
        counts: {
            kurdish: ALL_UNIQUE_WORDS.kurdish.length,
            english: ALL_UNIQUE_WORDS.english.length,
        },
    },
    ...CATEGORY_IDS.map((id) => ({
        id,
        counts: {
            kurdish: UNIQUE_WORDS_BY_CATEGORY[id].kurdish.length,
            english: UNIQUE_WORDS_BY_CATEGORY[id].english.length,
        },
    })),
];

function sanitizeCategories(raw) {
    if (!Array.isArray(raw) || raw.length === 0) return [ALL_CATEGORY_ID];
    const cleaned = [];
    const seen = new Set();

    for (let i = 0; i < raw.length; i++) {
        const item = typeof raw[i] === 'string' ? raw[i].trim().toLowerCase() : '';
        if (item === ALL_CATEGORY_ID) return [ALL_CATEGORY_ID];
        if (VALID_CATEGORY_SET.has(item) && !seen.has(item)) {
            seen.add(item);
            cleaned.push(item);
        }
    }

    if (cleaned.length === 0 || cleaned.length === CATEGORY_IDS.length) {
        return [ALL_CATEGORY_ID];
    }
    return cleaned;
}

function getCategoryMeta() {
    return CATEGORY_META.map((item) => ({
        id: item.id,
        counts: {
            kurdish: item.counts.kurdish,
            english: item.counts.english,
        },
    }));
}

function getWordsForCategories(language, categories) {
    const lang = language === 'english' ? 'english' : 'kurdish';
    const selected = sanitizeCategories(categories);

    if (selected.includes(ALL_CATEGORY_ID)) {
        return ALL_UNIQUE_WORDS[lang];
    }

    const pool = new Set();
    selected.forEach((catId) => {
        const list = UNIQUE_WORDS_BY_CATEGORY[catId] && UNIQUE_WORDS_BY_CATEGORY[catId][lang];
        if (Array.isArray(list)) {
            list.forEach((w) => pool.add(w));
        }
    });

    if (pool.size < 3) {
        return ALL_UNIQUE_WORDS[lang];
    }
    return Array.from(pool);
}

function areCategoryListsEqual(a, b) {
    const normA = sanitizeCategories(a).slice().sort();
    const normB = sanitizeCategories(b).slice().sort();
    if (normA.length !== normB.length) return false;
    return normA.every((val, idx) => val === normB[idx]);
}

module.exports = {
    ALL_CATEGORY_ID,
    CATEGORY_IDS,
    rawCategories,
    sanitizeCategories,
    getCategoryMeta,
    getWordsForCategories,
    areCategoryListsEqual,
};
