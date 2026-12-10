/* eslint-disable func-names */
/* global my */
if (typeof socket === 'undefined' && typeof io === 'function') {
    window.socket = io();
}

const params = window.location.toString().includes('?')
    ? window.location.toString().substring(window.location.toString().indexOf('?'))
    : '';
const searchParams = new URLSearchParams(params);
let language = 'kurdish';
let isRoomOwner = !searchParams.has('id');
let currentMaxPlayers = 8;
let currentMinPlayers = 2;
let currentIsPublic = false;
let currentPlayModalView = 'mode'; // 'mode' | 'create'
window.currentRoomID = searchParams.get('id') || '';

/* ── Word Category Selection State & Metadata ──────────────────────────── */
const DEFAULT_CATEGORY_IDS = [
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

let createSelectedCategories = ['all'];
let lobbySelectedCategories = ['all'];
let lastValidLobbyCategories = ['all'];

function getCategoryMetaList() {
    if (Array.isArray(window.WK_CATEGORY_META) && window.WK_CATEGORY_META.length > 0) {
        return window.WK_CATEGORY_META;
    }
    return [{ id: 'all', counts: { kurdish: 754, english: 740 } }].concat(
        DEFAULT_CATEGORY_IDS.map((id) => ({ id, counts: { kurdish: 0, english: 0 } })),
    );
}

function getSpecificCategoryIds() {
    return getCategoryMetaList()
        .map((c) => c.id)
        .filter((id) => id !== 'all');
}

function normalizeClientCategories(raw, { allowEmpty = false } = {}) {
    if (!Array.isArray(raw) || raw.length === 0) {
        return allowEmpty ? [] : ['all'];
    }
    const validIds = getSpecificCategoryIds();
    const validSet = new Set(validIds);
    const result = [];
    const seen = new Set();
    for (let i = 0; i < raw.length; i += 1) {
        const id = typeof raw[i] === 'string' ? raw[i].trim().toLowerCase() : '';
        if (id === 'all') return ['all'];
        if (validSet.has(id) && !seen.has(id)) {
            seen.add(id);
            result.push(id);
        }
    }
    if (result.length === 0) return allowEmpty ? [] : ['all'];
    if (result.length >= validIds.length && validIds.length > 0) return ['all'];
    return result;
}

function toggleCategorySelection(currentList, clickedId) {
    const specificIds = getSpecificCategoryIds();
    if (clickedId === 'all') {
        return ['all'];
    }
    if (!specificIds.includes(clickedId)) {
        return currentList;
    }
    // Single-tap narrowing: when "All" is active, tapping a specific card selects that card
    if (currentList.includes('all')) {
        return [clickedId];
    }
    const next = new Set(currentList);
    if (next.has(clickedId)) {
        next.delete(clickedId);
    } else {
        next.add(clickedId);
    }
    if (next.size === 0) return [];
    if (next.size >= specificIds.length) return ['all'];
    return specificIds.filter((id) => next.has(id));
}

function createSvgNode(tag, attrs = {}) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs).forEach((k) => el.setAttribute(k, String(attrs[k])));
    return el;
}

function createCategoryIconSvg(catId) {
    const svg = createSvgNode('svg', {
        viewBox: '0 0 24 24',
        width: '18',
        height: '18',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '2',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
    });

    const add = (tag, attrs) => svg.appendChild(createSvgNode(tag, attrs));

    switch (catId) {
        case 'all':
            add('rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 });
            add('rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 });
            add('rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 });
            add('rect', { x: 14, y: 14, width: 7, height: 7, rx: 1.5 });
            break;
        case 'animals':
            add('circle', { cx: 11, cy: 5.5, r: 1.6 });
            add('circle', { cx: 16.5, cy: 7.5, r: 1.5 });
            add('circle', { cx: 6.5, cy: 8.5, r: 1.5 });
            add('circle', { cx: 18.5, cy: 12.5, r: 1.4 });
            add('path', { d: 'M9 14.2c1.2-2.2 4.8-2.2 6 0 .8 1.5 1.8 2.4 1.3 4.1-.5 1.6-2.4 1.9-4.3 1.5-1.9.4-3.8.1-4.3-1.5-.5-1.7.5-2.6 1.3-4.1z' });
            break;
        case 'food':
            add('path', { d: 'M3 2v7c0 1.66 1.34 3 3 3h1v10' });
            add('path', { d: 'M7 2v7' });
            add('path', { d: 'M11 2v7c0 1.66-1.34 3-3 3' });
            add('path', { d: 'M16 14h4a1 1 0 0 0 1-1V5c0-1.66-1.34-3-3-3h-2v20' });
            break;
        case 'objects':
            add('path', { d: 'M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z' });
            add('path', { d: 'm3.3 7 8.7 5 8.7-5' });
            add('path', { d: 'M12 22V12' });
            break;
        case 'nature':
            add('circle', { cx: 8, cy: 8, r: 3 });
            add('path', { d: 'M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M4 4l1 1M11 11l1 1' });
            add('path', { d: 'M3 20l5.5-7 3.5 4 3-3.5L21 20H3z' });
            break;
        case 'body':
            add('path', { d: 'M18 11V6a2 2 0 0 0-4 0v4' });
            add('path', { d: 'M14 10V4a2 2 0 0 0-4 0v6' });
            add('path', { d: 'M10 10.5V6a2 2 0 0 0-4 0v8' });
            add('path', { d: 'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15' });
            break;
        case 'professions':
            add('rect', { x: 2, y: 7, width: 20, height: 14, rx: 2 });
            add('path', { d: 'M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2' });
            add('path', { d: 'M2 13h20' });
            break;
        case 'sports':
            add('path', { d: 'M6 9H4.5a2.5 2.5 0 0 1 0-5H6' });
            add('path', { d: 'M18 9h1.5a2.5 2.5 0 0 0 0-5H18' });
            add('path', { d: 'M4 22h16' });
            add('path', { d: 'M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22' });
            add('path', { d: 'M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22' });
            add('path', { d: 'M18 2H6v7a6 6 0 0 0 12 0V2Z' });
            break;
        case 'vehicles':
            add('path', { d: 'M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9L18 10l-2-4H8L6 10l-2.5 1.1C2.7 11.3 2 12.1 2 13v3c0 .6.4 1 1 1h2' });
            add('circle', { cx: 7, cy: 17, r: 2 });
            add('circle', { cx: 17, cy: 17, r: 2 });
            add('path', { d: 'M9 17h6' });
            break;
        case 'places':
            add('rect', { x: 4, y: 3, width: 16, height: 18, rx: 1.5 });
            add('path', { d: 'M9 21v-4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v4' });
            add('path', { d: 'M8 7h.01M12 7h.01M16 7h.01M8 11h.01M12 11h.01M16 11h.01' });
            break;
        case 'science':
            add('path', { d: 'M10 2v6.5L4.8 18.1A2 2 0 0 0 6.55 21h10.9a2 2 0 0 0 1.75-2.9L14 8.5V2' });
            add('path', { d: 'M8.5 2h7' });
            add('path', { d: 'M7 15h10' });
            break;
        default:
            add('circle', { cx: 12, cy: 12, r: 9 });
    }
    return svg;
}

function createCheckSvg() {
    const svg = createSvgNode('svg', {
        viewBox: '0 0 24 24',
        width: '12',
        height: '12',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '3.4',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
    });
    svg.appendChild(createSvgNode('polyline', { points: '20 6 9 17 4 12' }));
    return svg;
}

function renderCategoryPicker({
    gridId,
    summaryId,
    selectAllId,
    clearAllId,
    selectedList,
    wordLang,
    readOnly = false,
    onSelect,
}) {
    const grid = document.getElementById(gridId);
    if (!grid) return;

    const metaList = getCategoryMetaList();
    const langKey = wordLang === 'english' ? 'english' : 'kurdish';
    const isAllActive = selectedList.includes('all');
    const selectedSet = new Set(selectedList);

    const allMeta = metaList.find((m) => m.id === 'all');
    const maxWords = allMeta && allMeta.counts ? allMeta.counts[langKey] : 0;

    grid.innerHTML = '';
    grid.classList.toggle('is-readonly', Boolean(readOnly));

    metaList.forEach((item) => {
        const isAllCard = item.id === 'all';
        const isSelected = isAllCard ? isAllActive : (!isAllActive && selectedSet.has(item.id));
        const isIncluded = !isAllCard && isAllActive;
        const count = item.counts && typeof item.counts[langKey] === 'number' ? item.counts[langKey] : 0;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `wkc-card wkc-cat-${item.id}`;
        if (isAllCard) btn.classList.add('is-all-card');
        if (isSelected) btn.classList.add('is-selected');
        if (isIncluded) btn.classList.add('is-included');
        if (readOnly) {
            btn.disabled = true;
            btn.setAttribute('aria-disabled', 'true');
        }
        btn.setAttribute('aria-pressed', String(isSelected || isIncluded));
        btn.dataset.categoryId = item.id;

        const iconWrap = document.createElement('span');
        iconWrap.className = 'wkc-icon';
        iconWrap.appendChild(createCategoryIconSvg(item.id));

        const copy = document.createElement('span');
        copy.className = 'wkc-copy';

        const nameEl = document.createElement('span');
        nameEl.className = 'wkc-name';
        nameEl.textContent = tr(`cat_${item.id}`);

        const countEl = document.createElement('span');
        countEl.className = 'wkc-count';
        countEl.textContent = tr('cat_words_unit', { n: count });

        copy.append(nameEl);
        if (isAllCard) {
            const subEl = document.createElement('span');
            subEl.className = 'wkc-all-meta';
            subEl.textContent = `${tr('cat_words_unit', { n: count })} · ${tr('cat_all_sub')}`;
            copy.append(subEl);
        } else {
            copy.append(countEl);
        }

        const check = document.createElement('span');
        check.className = 'wkc-check';
        check.appendChild(createCheckSvg());

        btn.append(iconWrap, copy, check);

        if (!readOnly && typeof onSelect === 'function') {
            btn.addEventListener('click', () => {
                onSelect(item.id);
            });
        }
        grid.appendChild(btn);
    });

    const summaryEl = document.getElementById(summaryId);
    if (summaryEl) {
        if (isAllActive) {
            summaryEl.classList.remove('is-error');
            summaryEl.textContent = tr('cat_summary_all', { n: maxWords });
        } else if (selectedList.length === 0) {
            summaryEl.classList.add('is-error');
            summaryEl.textContent = tr('cat_none_selected');
        } else {
            summaryEl.classList.remove('is-error');
            let sum = 0;
            metaList.forEach((m) => {
                if (m.id !== 'all' && selectedSet.has(m.id)) {
                    sum += (m.counts && m.counts[langKey]) || 0;
                }
            });
            const capped = maxWords > 0 ? Math.min(sum, maxWords) : sum;
            summaryEl.textContent = tr('cat_summary_count', { c: selectedList.length, n: capped });
        }
    }

    const selectAllBtn = document.getElementById(selectAllId);
    const clearAllBtn = document.getElementById(clearAllId);
    if (selectAllBtn) {
        selectAllBtn.disabled = Boolean(readOnly || isAllActive);
    }
    if (clearAllBtn) {
        clearAllBtn.disabled = Boolean(readOnly || selectedList.length === 0);
    }
}

function renderCreateCategoriesUI() {
    const wordLangEl = document.getElementById('createWordLang');
    const wordLang = wordLangEl ? wordLangEl.value : 'kurdish';
    renderCategoryPicker({
        gridId: 'createCategoriesGrid',
        summaryId: 'createCatSummary',
        selectAllId: 'createCatSelectAll',
        clearAllId: 'createCatClearAll',
        selectedList: createSelectedCategories,
        wordLang,
        readOnly: false,
        onSelect: (catId) => {
            const wasActive = catId === 'all'
                ? createSelectedCategories.includes('all')
                : (!createSelectedCategories.includes('all') && createSelectedCategories.includes(catId));
            createSelectedCategories = toggleCategorySelection(createSelectedCategories, catId);
            playAudioSfx(wasActive && catId !== 'all' ? 'categoryUnselect' : 'categorySelect');
            renderCreateCategoriesUI();
        },
    });
    const submitBtn = document.getElementById('createRoom');
    if (submitBtn) {
        submitBtn.classList.toggle('is-cat-empty', createSelectedCategories.length === 0);
    }
}

function renderLobbyCategoriesUI() {
    const wordLangEl = document.getElementById('language');
    const wordLang = wordLangEl ? wordLangEl.value : language;
    const actionsWrap = document.getElementById('lobbyCatActions');
    if (actionsWrap) actionsWrap.classList.toggle('d-none', !isRoomOwner);

    renderCategoryPicker({
        gridId: 'lobbyCategoriesGrid',
        summaryId: 'lobbyCatSummary',
        selectAllId: 'lobbyCatSelectAll',
        clearAllId: 'lobbyCatClearAll',
        selectedList: lobbySelectedCategories,
        wordLang,
        readOnly: !isRoomOwner,
        onSelect: (catId) => {
            if (!isRoomOwner) return;
            const wasActive = catId === 'all'
                ? lobbySelectedCategories.includes('all')
                : (!lobbySelectedCategories.includes('all') && lobbySelectedCategories.includes(catId));
            lobbySelectedCategories = toggleCategorySelection(lobbySelectedCategories, catId);
            playAudioSfx(wasActive && catId !== 'all' ? 'categoryUnselect' : 'categorySelect');
            if (lobbySelectedCategories.length > 0) {
                lastValidLobbyCategories = lobbySelectedCategories.slice();
                renderLobbyCategoriesUI();
                updateStartButtonState();
                updateSettings();
            } else {
                renderLobbyCategoriesUI();
                updateStartButtonState();
            }
        },
    });
}

const LOBBY_SEAT_COLORS = [
    '#2563eb',
    '#e11d48',
    '#059669',
    '#d97706',
    '#7c3aed',
    '#0891b2',
    '#ea580c',
    '#db2777',
    '#4f46e5',
    '#16a34a',
    '#0284c7',
    '#9333ea',
];
let knownLobbyPlayerIds = new Set();
let lastLobbyPlayers = [];
let lobbyHasCompletedGame = false;
let lobbyLastWinner = null;

/* ── Smart Matchmaking Client State (zero leaked timers!) ─────────────── */
const SEARCH_DURATION_SEC = 60;
const searchState = {
    active: false,
    startedAt: 0,
    expiresAt: 0,
    tickTimer: null,
    safetyTimer: null,
    transitionTimer: null,
    lastWaitingCount: 1,
    lastOpenRooms: 0,
    filters: { language: 'any', difficulty: 'all' },
};

let lastAutoStartState = { active: false, secondsLeft: 0, minPlayers: 2, playerCount: 0 };

window.canvasScriptState = window.canvasScriptState || 'idle'; // 'idle' | 'loading' | 'ready'
window.pendingCanvasReadOnly = true;
window.pendingStrokes = [];

function playAudioSfx(name, opts) {
    if (window.wkAudio && typeof window.wkAudio.playSfx === 'function') {
        window.wkAudio.playSfx(name, opts);
    }
}

function setAudioScreen(screenName, opts) {
    if (window.wkAudio && typeof window.wkAudio.setScreen === 'function') {
        window.wkAudio.setScreen(screenName, opts);
    }
}

const pop = { play: () => playAudioSfx('playerJoin') };
const exit = { play: () => playAudioSfx('playerLeave') };
const menuClick = {
    play: () => {
        playAudioSfx('click');
        if (typeof window.wkVibrate === 'function') window.wkVibrate(10);
    },
};

function tr(key, vars) {
    if (window.wkI18n && typeof window.wkI18n.t === 'function') {
        return window.wkI18n.t(key, vars);
    }
    return key;
}
window.tr = tr;

function formatMMSS(totalSeconds) {
    const clamped = Math.max(0, Math.min(SEARCH_DURATION_SEC, Math.floor(totalSeconds)));
    const mm = String(Math.floor(clamped / 60)).padStart(2, '0');
    const ss = String(clamped % 60).padStart(2, '0');
    return `${mm}:${ss}`;
}

/* ── Animate.css helper ────────────────────────────────────────────────── */
function animateCSS(element, animation, selector = true) {
    return new Promise((resolve) => {
        const node = selector ? document.querySelector(element) : element;
        if (!node) {
            resolve('No node');
            return;
        }
        if (window.wkPrefs && typeof window.wkPrefs.isReducedMotion === 'function' && window.wkPrefs.isReducedMotion()) {
            resolve('Reduced motion');
            return;
        }
        const animationName = `animate__${animation}`;
        node.classList.add('animate__animated', animationName);
        let done = false;
        function handleAnimationEnd(event) {
            if (event) event.stopPropagation();
            if (done) return;
            done = true;
            node.classList.remove('animate__animated', animationName);
            resolve('Animation ended');
        }
        node.addEventListener('animationend', handleAnimationEnd, { once: true });
        setTimeout(() => handleAnimationEnd(), 1100);
    });
}
window.animateCSS = animateCSS;

/* ── Toast helper ──────────────────────────────────────────────────────── */
function showToast(msg, type = 'danger') {
    const existing = document.querySelector('#gameToast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'gameToast';
    toast.className = `wk-toast wk-toast-${type}`;
    toast.textContent = msg;
    document.body.appendChild(toast);
    setTimeout(() => { if (toast.parentNode) toast.remove(); }, 3400);
}
window.showToast = showToast;

/* ── Clipboard helper with safe fallback ───────────────────────────────── */
async function copyToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (_) {
            // Fall through to execCommand fallback
        }
    }
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    } catch (_) {
        return false;
    }
}
window.copyToClipboard = copyToClipboard;

/* ── Safe canvas helpers (work even before canvas.js finishes loading) ─── */
window.setCanvasReadOnly = function setCanvasReadOnly(readOnly) {
    window.pendingCanvasReadOnly = Boolean(readOnly);
    if (window.pad && typeof window.pad.setReadOnly === 'function') {
        window.pad.setReadOnly(window.pendingCanvasReadOnly);
    }
};

window.clearGameCanvas = function clearGameCanvas() {
    window.pendingStrokes = [];
    if (window.pad && typeof window.pad.clear === 'function') {
        window.pad.clear();
    }
};

function ensureCanvasLoaded(onReady) {
    if (window.canvasScriptState === 'ready') {
        if (typeof window.resizeCanvas === 'function') window.resizeCanvas();
        if (typeof onReady === 'function') onReady();
        return;
    }
    if (window.canvasScriptState === 'loading') {
        window.addEventListener('krd:canvasReady', () => {
            if (typeof onReady === 'function') onReady();
        }, { once: true });
        return;
    }

    window.canvasScriptState = 'loading';
    const canvas = document.createElement('script');
    canvas.src = 'js/canvas.js';

    canvas.addEventListener('load', () => {
        window.canvasScriptState = 'ready';
        window.dispatchEvent(new CustomEvent('krd:canvasReady'));
        if (typeof onReady === 'function') onReady();
    });

    canvas.addEventListener('error', () => {
        window.canvasScriptState = 'idle';
        showToast('Could not load drawing canvas.');
    });

    document.body.append(canvas);
}
window.ensureCanvasLoaded = ensureCanvasLoaded;

function updateLiveRoomBadge(roomID) {
    if (roomID) window.currentRoomID = roomID;
    const badge = document.querySelector('#liveRoomCode');
    if (badge && window.currentRoomID) {
        badge.textContent = window.currentRoomID;
        badge.classList.remove('d-none');
    }
}
window.updateLiveRoomBadge = updateLiveRoomBadge;

/* ════════════════════════════════════════════════════════════════════════
   Match Filters & Room Type Cards Helpers
   ════════════════════════════════════════════════════════════════════════ */
function getSelectedMatchFilters() {
    const langEl = document.getElementById('matchLangFilter');
    const diffEl = document.getElementById('matchDiffFilter');
    return {
        language: langEl ? langEl.value : 'any',
        difficulty: diffEl ? diffEl.value : 'all',
    };
}

function formatFilterSummary(filters) {
    const parts = [];
    if (filters.language === 'kurdish') parts.push('کوردی');
    else if (filters.language === 'english') parts.push('English');
    if (filters.difficulty && filters.difficulty !== 'all') {
        parts.push(tr(`diff_${filters.difficulty}`));
    }
    return parts.length > 0 ? parts.join(' · ') : tr('match_filters_any');
}

function refreshMatchFilterSummary() {
    const filters = getSelectedMatchFilters();
    const summaryEl = document.getElementById('matchFilterSummary');
    if (summaryEl) {
        summaryEl.textContent = formatFilterSummary(filters);
    }
    const tagEl = document.getElementById('searchFilterTag');
    if (tagEl && searchState.active) {
        const langTxt = searchState.filters.language === 'any'
            ? tr('lang_any')
            : (searchState.filters.language === 'kurdish' ? 'کوردی (Sorani)' : 'English');
        const diffTxt = tr(`diff_${searchState.filters.difficulty || 'all'}`);
        tagEl.textContent = `${langTxt} · ${diffTxt}`;
    }
}

/* ════════════════════════════════════════════════════════════════════════
   Live Public Room Discovery & Quick Join State
   ════════════════════════════════════════════════════════════════════════ */
const liveRoomsState = {
    subscribed: false,
    loading: false,
    error: false,
    rooms: [],
    joiningCode: '',
    quickJoining: false,
    noRoomsOffer: false,
    actionTimer: null,
    refreshAnimTimer: null,
};

function clearDiscoveryActionTimer() {
    if (liveRoomsState.actionTimer) {
        clearTimeout(liveRoomsState.actionTimer);
        liveRoomsState.actionTimer = null;
    }
}

function resetDiscoveryJoinPending() {
    clearDiscoveryActionTimer();
    liveRoomsState.joiningCode = '';
    liveRoomsState.quickJoining = false;
}

function isPlayModeDiscoveryVisible() {
    const modal = document.getElementById('playModeModal');
    return Boolean(modal && !modal.classList.contains('d-none') && currentPlayModalView === 'mode');
}

function getFilteredLiveRooms() {
    const filters = getSelectedMatchFilters();
    const list = Array.isArray(liveRoomsState.rooms) ? liveRoomsState.rooms : [];
    return list.filter((room) => {
        if (!room || !room.room_code) return false;
        const vis = String(room.visibility || 'PUBLIC').toUpperCase();
        if (vis !== 'PUBLIC') return false;
        const status = String(room.status || 'WAITING').toUpperCase();
        if (status === 'FINISHED' || status === 'EXPIRED') return false;
        const count = Number(room.player_count) || 0;
        const max = Number(room.max_players) || 8;
        if (count >= max || room.is_full) return false;

        const roomLang = room.settings && room.settings.language ? room.settings.language : 'kurdish';
        const roomDiff = room.settings && room.settings.difficulty ? room.settings.difficulty : 'all';
        if (filters.language !== 'any' && roomLang !== filters.language) return false;
        if (filters.difficulty !== 'all' && roomDiff !== filters.difficulty) return false;
        return true;
    });
}

function formatRoomStatusMeta(status) {
    const norm = String(status || 'WAITING').toUpperCase();
    if (norm === 'STARTING') return { cls: 'is-starting', label: tr('room_status_starting') };
    if (norm === 'PLAYING') return { cls: 'is-playing', label: tr('room_status_playing') };
    return { cls: 'is-waiting', label: tr('room_status_waiting') };
}

function buildLiveRoomCard(room) {
    const card = document.createElement('article');
    card.className = 'wk-room-card';
    card.dataset.roomCode = room.room_code;

    const top = document.createElement('div');
    top.className = 'wk-room-card-top';

    const identity = document.createElement('div');
    identity.className = 'wk-room-card-identity';

    const nameEl = document.createElement('h4');
    nameEl.className = 'wk-room-card-name';
    nameEl.textContent = room.room_name || room.room_code;

    const codeEl = document.createElement('div');
    codeEl.className = 'wk-room-card-code';
    codeEl.textContent = `${tr('room_code_prefix')} ${room.room_code}`;

    identity.append(nameEl, codeEl);

    const statusMeta = formatRoomStatusMeta(room.status);
    const statusEl = document.createElement('span');
    statusEl.className = `wk-room-status ${statusMeta.cls}`;
    const dot = document.createElement('span');
    dot.className = 'wk-room-status-dot';
    dot.setAttribute('aria-hidden', 'true');
    const statusText = document.createElement('span');
    statusText.textContent = statusMeta.label;
    statusEl.append(dot, statusText);

    top.append(identity, statusEl);

    const bottom = document.createElement('div');
    bottom.className = 'wk-room-card-bottom';

    const meta = document.createElement('div');
    meta.className = 'wk-room-meta';

    const count = Number(room.player_count) || 0;
    const max = Number(room.max_players) || 8;

    const playersLine = document.createElement('span');
    playersLine.className = 'wk-room-players-line';
    const userIcon = createSvgNode('svg', {
        width: '13',
        height: '13',
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '2.4',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
    });
    userIcon.appendChild(createSvgNode('path', { d: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2' }));
    userIcon.appendChild(createSvgNode('circle', { cx: '9', cy: '7', r: '4' }));
    const playersTxt = document.createElement('span');
    playersTxt.textContent = tr('room_players_capacity', { count, max });
    playersLine.append(userIcon, playersTxt);

    const langKey = room.settings && room.settings.language === 'english'
        ? 'lang_english_short'
        : 'lang_kurdish_short';
    const diffKey = `diff_${(room.settings && room.settings.difficulty) || 'all'}`;
    const langLine = document.createElement('span');
    langLine.className = 'wk-room-lang-line';
    langLine.textContent = `${tr(langKey)} · ${tr(diffKey)}`;

    meta.append(playersLine, langLine);

    const isWaiting = String(room.status || 'WAITING').toUpperCase() === 'WAITING';
    const canJoin = isWaiting && count < max && !room.is_full;
    const isJoiningThis = liveRoomsState.joiningCode === room.room_code;

    const joinBtn = document.createElement('button');
    joinBtn.type = 'button';
    joinBtn.className = 'wk-mini-btn wk-mini-green wk-room-join-btn';
    joinBtn.disabled = !canJoin || Boolean(liveRoomsState.joiningCode) || liveRoomsState.quickJoining;
    joinBtn.textContent = isJoiningThis
        ? tr('btn_joining')
        : (canJoin ? tr('btn_join') : tr('room_status_full'));
    joinBtn.addEventListener('click', () => {
        joinDiscoveredRoom(room.room_code);
    });

    bottom.append(meta, joinBtn);
    card.append(top, bottom);
    return card;
}

function renderLiveRoomsSection() {
    const countEl = document.getElementById('liveRoomsCountText');
    const loadingEl = document.getElementById('liveRoomsLoading');
    const errorEl = document.getElementById('liveRoomsError');
    const emptyEl = document.getElementById('liveRoomsEmpty');
    const emptyTitleEl = document.getElementById('liveRoomsEmptyTitle');
    const emptyDescEl = document.getElementById('liveRoomsEmptyDesc');
    const clearFiltersBtn = document.getElementById('clearLiveFiltersBtn');
    const listEl = document.getElementById('liveRoomsList');
    const quickBanner = document.getElementById('quickJoinNoRoomsBanner');
    const quickBtn = document.getElementById('quickJoinBtn');

    if (!listEl) return;

    const allRooms = Array.isArray(liveRoomsState.rooms) ? liveRoomsState.rooms : [];
    const filteredRooms = getFilteredLiveRooms();
    const filters = getSelectedMatchFilters();
    const hasActiveFilters = filters.language !== 'any' || filters.difficulty !== 'all';

    if (countEl) {
        countEl.textContent = tr('live_rooms_count', { n: filteredRooms.length });
    }
    if (quickBanner) {
        quickBanner.classList.toggle('d-none', !liveRoomsState.noRoomsOffer);
    }
    if (quickBtn) {
        quickBtn.disabled = Boolean(liveRoomsState.quickJoining) || Boolean(liveRoomsState.joiningCode);
        const span = quickBtn.querySelector('span');
        if (span) {
            span.textContent = liveRoomsState.quickJoining ? tr('btn_joining') : tr('btn_quick_join');
        }
    }

    if (loadingEl) loadingEl.classList.toggle('d-none', !liveRoomsState.loading);
    if (errorEl) errorEl.classList.toggle('d-none', liveRoomsState.loading || !liveRoomsState.error);

    if (liveRoomsState.loading || liveRoomsState.error) {
        if (emptyEl) emptyEl.classList.add('d-none');
        listEl.classList.add('d-none');
        return;
    }

    if (filteredRooms.length === 0) {
        listEl.classList.add('d-none');
        listEl.innerHTML = '';
        if (emptyEl) emptyEl.classList.remove('d-none');
        const filteredEmpty = allRooms.length > 0 && hasActiveFilters;
        if (emptyTitleEl) {
            emptyTitleEl.textContent = tr(filteredEmpty ? 'live_rooms_filtered_empty_title' : 'live_rooms_empty_title');
        }
        if (emptyDescEl) {
            emptyDescEl.textContent = tr(filteredEmpty ? 'live_rooms_filtered_empty_desc' : 'live_rooms_empty_desc');
        }
        if (clearFiltersBtn) {
            clearFiltersBtn.classList.toggle('d-none', !filteredEmpty);
        }
        return;
    }

    if (emptyEl) emptyEl.classList.add('d-none');
    listEl.classList.remove('d-none');
    listEl.innerHTML = '';
    const frag = document.createDocumentFragment();
    filteredRooms.forEach((room) => {
        frag.appendChild(buildLiveRoomCard(room));
    });
    listEl.appendChild(frag);
}

async function fetchLiveRoomsFallback({ showLoading = false } = {}) {
    if (showLoading && liveRoomsState.rooms.length === 0) {
        liveRoomsState.loading = true;
        liveRoomsState.error = false;
        renderLiveRoomsSection();
    }
    try {
        const res = await fetch('/api/rooms', { headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        liveRoomsState.loading = false;
        liveRoomsState.error = false;
        liveRoomsState.rooms = Array.isArray(data && data.rooms) ? data.rooms : [];
        if (liveRoomsState.rooms.length > 0) {
            liveRoomsState.noRoomsOffer = false;
        }
        renderLiveRoomsSection();
    } catch {
        liveRoomsState.loading = false;
        if (liveRoomsState.rooms.length === 0) {
            liveRoomsState.error = true;
        }
        renderLiveRoomsSection();
    }
}

function requestRoomDiscoverySubscribe({ showLoading = true } = {}) {
    liveRoomsState.subscribed = true;
    liveRoomsState.error = false;
    if (showLoading && liveRoomsState.rooms.length === 0) {
        liveRoomsState.loading = true;
        renderLiveRoomsSection();
    }
    if (typeof socket !== 'undefined' && socket && socket.connected) {
        socket.emit('subscribeRoomDiscovery');
    } else {
        fetchLiveRoomsFallback({ showLoading });
    }
}

function requestRoomDiscoveryUnsubscribe() {
    if (!liveRoomsState.subscribed) return;
    liveRoomsState.subscribed = false;
    resetDiscoveryJoinPending();
    if (typeof socket !== 'undefined' && socket && socket.connected) {
        socket.emit('unsubscribeRoomDiscovery');
    }
}

function joinDiscoveredRoom(roomCode) {
    if (!roomCode || liveRoomsState.joiningCode || liveRoomsState.quickJoining) return;
    menuClick.play();
    const name = requirePlayerName('quickPlayerName');
    if (!name) return;

    liveRoomsState.noRoomsOffer = false;
    liveRoomsState.joiningCode = roomCode;
    renderLiveRoomsSection();

    clearDiscoveryActionTimer();
    liveRoomsState.actionTimer = setTimeout(() => {
        if (liveRoomsState.joiningCode === roomCode) {
            liveRoomsState.joiningCode = '';
            renderLiveRoomsSection();
        }
    }, 6000);

    socket.emit('joinRoom', {
        id: roomCode,
        sessionId: typeof window.getWkSessionId === 'function' ? window.getWkSessionId() : '',
        player: { name: my.name, avatar: my.avatar },
    });
}

function triggerQuickJoin() {
    if (liveRoomsState.quickJoining || liveRoomsState.joiningCode) return;
    menuClick.play();
    const name = requirePlayerName('quickPlayerName');
    if (!name) return;

    const filters = getSelectedMatchFilters();
    liveRoomsState.noRoomsOffer = false;
    liveRoomsState.quickJoining = true;
    renderLiveRoomsSection();

    clearDiscoveryActionTimer();
    liveRoomsState.actionTimer = setTimeout(() => {
        if (liveRoomsState.quickJoining) {
            liveRoomsState.quickJoining = false;
            renderLiveRoomsSection();
        }
    }, 6000);

    socket.emit('quickJoinRoom', {
        name: my.name,
        avatar: my.avatar,
        sessionId: typeof window.getWkSessionId === 'function' ? window.getWkSessionId() : '',
        language: filters.language,
        difficulty: filters.difficulty,
    });
}

function setCreateRoomType(type) {
    const isPub = type === 'public';
    const hidden = document.getElementById('createVisibility');
    if (hidden) hidden.value = isPub ? 'public' : 'private';

    const pubCard = document.getElementById('selectPublicRoomType');
    const privCard = document.getElementById('selectPrivateRoomType');
    if (pubCard) {
        pubCard.classList.toggle('is-selected', isPub);
        pubCard.setAttribute('aria-checked', String(isPub));
    }
    if (privCard) {
        privCard.classList.toggle('is-selected', !isPub);
        privCard.setAttribute('aria-checked', String(!isPub));
    }

    const minGroup = document.getElementById('createMinPlayersGroup');
    if (minGroup) {
        minGroup.classList.toggle('wk-field-muted', !isPub);
        const minSel = document.getElementById('createMinPlayers');
        if (minSel) minSel.disabled = !isPub;
    }

    const submitBtn = document.getElementById('createRoom');
    const submitText = document.getElementById('createRoomSubmitText');
    if (submitBtn) {
        submitBtn.classList.toggle('wk-btn-blue', isPub);
        submitBtn.classList.toggle('wk-btn-purple', !isPub);
    }
    if (submitText) {
        const key = isPub ? 'btn_create_public' : 'btn_create_private';
        submitText.setAttribute('data-i18n', key);
        submitText.textContent = tr(key);
    }
}

function syncCreateMinPlayersLimit() {
    const maxEl = document.getElementById('createMaxPlayers');
    const minEl = document.getElementById('createMinPlayers');
    if (!maxEl || !minEl) return;
    const maxVal = Number(maxEl.value) || 8;
    Array.from(minEl.options).forEach((opt) => {
        opt.disabled = Number(opt.value) > maxVal;
    });
    if (Number(minEl.value) > maxVal) {
        minEl.value = String(Math.max(2, Math.min(maxVal, 6)));
    }
}

function syncLobbyMinPlayersLimit() {
    const maxEl = document.getElementById('maxPlayers');
    const minEl = document.getElementById('minPlayers');
    if (!maxEl || !minEl) return;
    const maxVal = Number(maxEl.value) || 8;
    Array.from(minEl.options).forEach((opt) => {
        opt.disabled = Number(opt.value) > maxVal;
    });
    if (Number(minEl.value) > maxVal) {
        minEl.value = String(Math.max(2, Math.min(maxVal, 6)));
        currentMinPlayers = Number(minEl.value);
    }
}

/* ════════════════════════════════════════════════════════════════════════
   Full-Screen Animated 60-Second Searching Manager
   ════════════════════════════════════════════════════════════════════════ */
function clearSearchTimers() {
    if (searchState.tickTimer) {
        clearInterval(searchState.tickTimer);
        searchState.tickTimer = null;
    }
    if (searchState.safetyTimer) {
        clearTimeout(searchState.safetyTimer);
        searchState.safetyTimer = null;
    }
    if (searchState.transitionTimer) {
        clearTimeout(searchState.transitionTimer);
        searchState.transitionTimer = null;
    }
}

function renderSearchStats() {
    const waitEl = document.getElementById('searchWaitingCount');
    if (waitEl) {
        const n = Math.max(1, Number(searchState.lastWaitingCount) || 1);
        waitEl.textContent = n <= 1 ? tr('waiting_meta_single') : tr('waiting_meta_multi', { n });
    }
    const roomsEl = document.getElementById('searchOpenRoomsCount');
    if (roomsEl) {
        const r = Math.max(0, Number(searchState.lastOpenRooms) || 0);
        if (r === 0) roomsEl.textContent = tr('open_rooms_zero');
        else if (r === 1) roomsEl.textContent = tr('open_rooms_one');
        else roomsEl.textContent = tr('open_rooms_many', { n: r });
    }
    refreshMatchFilterSummary();
}

function updateSearchTimerUI() {
    if (!searchState.active) return;
    const now = Date.now();
    const totalMs = SEARCH_DURATION_SEC * 1000;
    const elapsedMs = Math.max(0, Math.min(totalMs, now - searchState.startedAt));
    const elapsedSec = Math.floor(elapsedMs / 1000);
    const pct = Math.min(100, (elapsedMs / totalMs) * 100);

    const timerEl = document.getElementById('searchTimerText');
    if (timerEl) timerEl.textContent = formatMMSS(elapsedSec);

    const barEl = document.getElementById('searchProgressBar');
    if (barEl) barEl.style.width = `${pct.toFixed(1)}%`;

    const trackEl = document.getElementById('searchProgressTrack');
    if (trackEl) trackEl.setAttribute('aria-valuenow', String(elapsedSec));
}

function resetSearchingCardVisual() {
    const card = document.getElementById('searchCard');
    if (card) card.classList.remove('is-found');
    const globe = document.querySelector('#searchingScreen .wk-core-globe');
    const check = document.querySelector('#searchingScreen .wk-core-check');
    if (globe) globe.classList.remove('d-none');
    if (check) check.classList.add('d-none');

    const title = document.getElementById('searchHeading');
    const sub = document.getElementById('searchSubtitle');
    if (title) title.textContent = tr('search_title');
    if (sub) sub.textContent = tr('search_subtitle');

    const cancelBtn = document.getElementById('cancelSearchScreenBtn');
    if (cancelBtn) cancelBtn.disabled = false;
}

function hideSearchingScreen({ cancelOnServer = false } = {}) {
    clearSearchTimers();
    const wasActive = searchState.active;
    searchState.active = false;

    const screen = document.getElementById('searchingScreen');
    if (screen) screen.classList.add('d-none');

    if (cancelOnServer && wasActive) {
        socket.emit('cancelPublicSearch');
    }
}

function showNoGameFoundPopup() {
    hideSearchingScreen({ cancelOnServer: false });

    const landing = document.getElementById('landing');
    if (landing) landing.classList.remove('d-none');
    const menuStack = document.getElementById('mainMenuButtons');
    if (menuStack) menuStack.classList.add('wk-dimmed');

    const modal = document.getElementById('noGameFoundModal');
    if (modal) modal.classList.remove('d-none');
    setAudioScreen('menu');
}

function startPublicMatchmaking(overrideFilters = null) {
    const name = requirePlayerName('quickPlayerName');
    if (!name) return false;

    const filters = overrideFilters || getSelectedMatchFilters();
    searchState.filters = {
        language: filters.language || 'any',
        difficulty: filters.difficulty || 'all',
    };

    clearSearchTimers();
    closeAllModals({ keepSearch: true });

    const landing = document.getElementById('landing');
    if (landing) landing.classList.add('d-none');
    const settingsEl = document.getElementById('settings');
    if (settingsEl) settingsEl.classList.add('d-none');

    resetSearchingCardVisual();
    searchState.active = true;
    searchState.startedAt = Date.now();
    searchState.expiresAt = searchState.startedAt + SEARCH_DURATION_SEC * 1000;
    searchState.lastWaitingCount = 1;
    searchState.lastOpenRooms = 0;

    const timerEl = document.getElementById('searchTimerText');
    if (timerEl) timerEl.textContent = '00:00';
    const barEl = document.getElementById('searchProgressBar');
    if (barEl) barEl.style.width = '0%';
    renderSearchStats();

    const screen = document.getElementById('searchingScreen');
    if (screen) screen.classList.remove('d-none');
    setAudioScreen('search');

    // Tick once per second (CSS handles smooth progress bar interpolation)
    searchState.tickTimer = setInterval(updateSearchTimerUI, 1000);

    // Client-side safety fallback at 61s in case a server timeout packet was dropped
    searchState.safetyTimer = setTimeout(() => {
        if (!searchState.active) return;
        socket.emit('cancelPublicSearch');
        showNoGameFoundPopup();
    }, (SEARCH_DURATION_SEC + 1) * 1000);

    socket.emit('findPublicGame', {
        name: my.name,
        avatar: my.avatar,
        sessionId: typeof window.getWkSessionId === 'function' ? window.getWkSessionId() : '',
        language: searchState.filters.language,
        difficulty: searchState.filters.difficulty,
    });
    return true;
}

/* ── Modal Manager ─────────────────────────────────────────────────────── */
const ALL_MODAL_IDS = [
    'playModeModal',
    'settingsModal',
    'avatarModal',
    'tutorialModal',
    'aboutModal',
    'quitModal',
    'noGameFoundModal',
];

function closeAllModals({ keepSearch = false } = {}) {
    if (!keepSearch && searchState.active) {
        hideSearchingScreen({ cancelOnServer: true });
    }
    requestRoomDiscoveryUnsubscribe();
    ALL_MODAL_IDS.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.classList.add('d-none');
    });
    const menuStack = document.getElementById('mainMenuButtons');
    if (menuStack) menuStack.classList.remove('wk-dimmed');
}

function setPlayModalView(view) {
    currentPlayModalView = view === 'create' ? 'create' : 'mode';
    const modeView = document.getElementById('modeSelectView');
    const createView = document.getElementById('createRoomView');
    const backBtn = document.getElementById('playModalBackBtn');
    const titleEl = document.getElementById('playModalTitle');
    const playCard = document.querySelector('#playModeModal .wk-play-modal-card');
    const modalDock = document.querySelector('#playModeModal .wk-modal-dock');

    if (modeView) modeView.classList.toggle('d-none', currentPlayModalView !== 'mode');
    if (createView) createView.classList.toggle('d-none', currentPlayModalView !== 'create');
    if (backBtn) backBtn.classList.toggle('d-none', currentPlayModalView === 'mode');
    if (playCard) playCard.classList.toggle('is-create-mode', currentPlayModalView === 'create');
    if (modalDock) modalDock.classList.toggle('d-none', currentPlayModalView === 'create');

    if (titleEl) {
        const key = currentPlayModalView === 'create' ? 'create_room_header' : 'choose_mode_title';
        titleEl.setAttribute('data-i18n', key);
        titleEl.textContent = tr(key);
    }

    if (currentPlayModalView === 'create') {
        requestRoomDiscoveryUnsubscribe();
    } else if (isPlayModeDiscoveryVisible()) {
        requestRoomDiscoverySubscribe({ showLoading: liveRoomsState.rooms.length === 0 });
    }
}

function openModal(id) {
    menuClick.play();
    closeAllModals({ keepSearch: id === 'settingsModal' || id === 'avatarModal' });
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.classList.remove('d-none');

    if (id === 'settingsModal') {
        if (window.wkAudio && typeof window.wkAudio.syncUI === 'function') {
            window.wkAudio.syncUI();
        }
        if (window.wkPrefs && typeof window.wkPrefs.syncUI === 'function') {
            window.wkPrefs.syncUI();
        }
        if (typeof window.syncProfileUI === 'function') {
            window.syncProfileUI(null, { immediate: true, syncRoom: false });
        }
    }

    const menuStack = document.getElementById('mainMenuButtons');
    if (menuStack) menuStack.classList.add('wk-dimmed');

    if (id === 'playModeModal') {
        liveRoomsState.noRoomsOffer = false;
        setPlayModalView('mode');
        refreshMatchFilterSummary();
        if (typeof window.syncProfileUI === 'function') window.syncProfileUI();
        requestRoomDiscoverySubscribe({ showLoading: true });
    } else if (id === 'quitModal') {
        const ask = document.getElementById('quitAskView');
        const bye = document.getElementById('quitByeView');
        if (ask) ask.classList.remove('d-none');
        if (bye) bye.classList.add('d-none');
    }
}
window.openModal = openModal;

function openCreateRoomFlow(defaultRoomType = 'private') {
    closeAllModals();
    const landing = document.getElementById('landing');
    if (landing) landing.classList.remove('d-none');
    const modal = document.getElementById('playModeModal');
    if (modal) modal.classList.remove('d-none');
    const menuStack = document.getElementById('mainMenuButtons');
    if (menuStack) menuStack.classList.add('wk-dimmed');

    // Sync any selected match language/difficulty if coming from public timeout
    if (defaultRoomType === 'public') {
        const wordLang = document.getElementById('createWordLang');
        const diffEl = document.getElementById('createDifficulty');
        if (wordLang && (searchState.filters.language === 'kurdish' || searchState.filters.language === 'english')) {
            wordLang.value = searchState.filters.language;
        }
        if (diffEl && searchState.filters.difficulty) {
            diffEl.value = searchState.filters.difficulty;
        }
    }

    setCreateRoomType(defaultRoomType);
    syncCreateMinPlayersLimit();
    renderCreateCategoriesUI();
    setPlayModalView('create');
    if (typeof window.syncProfileUI === 'function') window.syncProfileUI();
}

window.setGameplayPerfMode = function setGameplayPerfMode(inGame) {
    document.body.classList.toggle('wk-in-game', Boolean(inGame));
};

/* ── Screen Transitions (Menu <-> Searching <-> Lobby <-> GameZone) ────── */
function showMainMenu() {
    window.setGameplayPerfMode(false);
    hideSearchingScreen({ cancelOnServer: true });
    closeAllModals();
    window.currentRoomID = '';
    knownLobbyPlayerIds = new Set();
    lastLobbyPlayers = [];
    lobbyHasCompletedGame = false;
    lobbyLastWinner = null;
    lastAutoStartState = { active: false, secondsLeft: 0, minPlayers: 2, playerCount: 0 };

    const settingsEl = document.getElementById('settings');
    if (settingsEl) settingsEl.classList.add('d-none');
    const gameZoneEl = document.getElementById('gameZone');
    if (gameZoneEl) gameZoneEl.classList.add('d-none');
    const gameEndedEl = document.getElementById('gameEnded');
    if (gameEndedEl) gameEndedEl.classList.add('d-none');
    const landingEl = document.getElementById('landing');
    if (landingEl) landingEl.classList.remove('d-none');
    setAudioScreen('menu');

    if (window.location.search.includes('id=') && window.history && typeof window.history.replaceState === 'function') {
        window.history.replaceState(null, '', '/');
    }
}
window.showMainMenu = showMainMenu;

function renderLobbyRematchStrip() {
    const strip = document.getElementById('lobbyRematchStrip');
    const textEl = document.getElementById('lobbyRematchText');
    if (!strip || !textEl) return;

    if (!lobbyHasCompletedGame) {
        strip.classList.add('d-none');
        return;
    }

    const parts = [];
    if (lobbyLastWinner && lobbyLastWinner.name) {
        parts.push(tr('lobby_last_winner', {
            name: lobbyLastWinner.name,
            score: lobbyLastWinner.score || 0,
        }));
    } else {
        parts.push(tr('lobby_rematch_ready'));
    }

    const stillViewing = lastLobbyPlayers.filter((p) => p && p.inLobby === false).length;
    if (stillViewing > 0) {
        parts.push(tr('lobby_waiting_return', { n: stillViewing }));
    }

    textEl.textContent = parts.join(' · ');
    strip.classList.remove('d-none');
}

function renderAutoStartBanner() {
    const banner = document.getElementById('autoStartBanner');
    const textEl = document.getElementById('autoStartText');
    if (!banner || !textEl) return;

    if (!currentIsPublic || lobbyHasCompletedGame) {
        banner.classList.add('d-none');
        banner.classList.remove('is-counting');
        return;
    }

    const playerCount = document.querySelectorAll('#playersDiv > .wk-lobby-player').length;
    banner.classList.remove('d-none');

    if (lastAutoStartState.active && lastAutoStartState.secondsLeft > 0) {
        banner.classList.add('is-counting');
        textEl.textContent = tr('autostart_countdown', { s: lastAutoStartState.secondsLeft });
    } else {
        banner.classList.remove('is-counting');
        const needed = Math.max(0, (currentMinPlayers || 2) - playerCount);
        if (needed > 0) {
            textEl.textContent = tr('autostart_waiting', { n: needed });
        } else {
            textEl.textContent = tr('hint_ready');
        }
    }
}

let settingsEmitTimer = null;
let lastLobbyCatSig = '';

function applyLobbySettingsUI(s = {}) {
    let shouldRenderCats = false;
    let shouldRenderSlots = false;

    if (s.maxPlayers !== undefined) {
        const nextMax = Number(s.maxPlayers) || 8;
        if (nextMax !== currentMaxPlayers) shouldRenderSlots = true;
        currentMaxPlayers = nextMax;
        const el = document.getElementById('maxPlayers');
        if (el) el.value = String(currentMaxPlayers);
    }
    if (s.minPlayers !== undefined) {
        currentMinPlayers = Number(s.minPlayers) || 2;
        const el = document.getElementById('minPlayers');
        if (el) el.value = String(currentMinPlayers);
    }
    syncLobbyMinPlayersLimit();

    if (s.rounds !== undefined) {
        const el = document.getElementById('rounds');
        if (el) el.value = String(s.rounds);
    }
    if (s.time !== undefined) {
        const el = document.getElementById('time');
        if (el) el.value = String(s.time);
    }
    if (s.difficulty !== undefined) {
        const el = document.getElementById('difficulty');
        if (el) el.value = String(s.difficulty);
    }
    if (s.language !== undefined) {
        if (language !== s.language) shouldRenderCats = true;
        language = s.language;
        const el = document.getElementById('language');
        if (el) el.value = String(s.language);
    }
    if (s.categories !== undefined) {
        lobbySelectedCategories = normalizeClientCategories(s.categories);
        lastValidLobbyCategories = lobbySelectedCategories.slice();
        shouldRenderCats = true;
    }
    if (s.hints !== undefined) {
        const el = document.getElementById('hints');
        if (el) el.value = String(s.hints);
    }
    if (s.wordCount !== undefined) {
        const el = document.getElementById('wordCount');
        if (el) el.value = String(s.wordCount);
    }
    if (s.probability !== undefined) {
        const probEl = document.getElementById('probability');
        if (probEl) probEl.value = String(s.probability);
    }
    if (Array.isArray(s.customWords)) {
        const cwEl = document.getElementById('customWords');
        if (cwEl) cwEl.value = s.customWords.join('\n');
    }
    syncProbabilitySliderUI();
    syncCustomWordsCountUI();

    const uiLang = window.wkI18n && typeof window.wkI18n.getLang === 'function' ? window.wkI18n.getLang() : 'en';
    const nextCatSig = `${language}|${uiLang}|${isRoomOwner}|${lobbySelectedCategories.join(',')}`;
    if (shouldRenderCats || nextCatSig !== lastLobbyCatSig) {
        lastLobbyCatSig = nextCatSig;
        renderLobbyCategoriesUI();
    }

    if (s.isPublic !== undefined) {
        currentIsPublic = Boolean(s.isPublic);
        const visEl = document.getElementById('roomVisibility');
        if (visEl) visEl.value = currentIsPublic ? 'public' : 'private';

        const minWrap = document.getElementById('minPlayersWrap');
        if (minWrap) minWrap.classList.toggle('d-none', !currentIsPublic);

        const visTag = document.getElementById('lobbyVisibilityLabel');
        if (visTag) {
            const key = currentIsPublic ? 'vis_public_short' : 'vis_private_short';
            visTag.setAttribute('data-i18n', key);
            visTag.textContent = tr(key);
            visTag.classList.toggle('is-public', currentIsPublic);
        }

        const visWrap = document.getElementById('lobbyVisibilityWrap');
        if (visWrap) visWrap.classList.toggle('is-public', currentIsPublic);
        const iconPriv = document.getElementById('lobbyVisIconPrivate');
        const iconPub = document.getElementById('lobbyVisIconPublic');
        if (iconPriv) iconPriv.classList.toggle('d-none', currentIsPublic);
        if (iconPub) iconPub.classList.toggle('d-none', !currentIsPublic);

        const helpEl = document.getElementById('roomVisibilityHelp');
        if (helpEl) {
            const hKey = currentIsPublic ? 'room_help_public' : 'room_help_private';
            helpEl.setAttribute('data-i18n', hKey);
            helpEl.textContent = tr(hKey);
        }
    }
    if (shouldRenderSlots) {
        renderEmptyLobbySlots();
    }
    updateLobbyPlayerCounter();
    updateStartButtonState();
    renderAutoStartBanner();
}
window.applyLobbySettingsUI = applyLobbySettingsUI;

function configureLobbyControlsForRole(owner) {
    isRoomOwner = Boolean(owner);
    const controlIds = [
        '#maxPlayers',
        '#minPlayers',
        '#rounds',
        '#time',
        '#difficulty',
        '#language',
        '#hints',
        '#wordCount',
        '#roomVisibility',
        '#customWords',
        '#probability',
    ];
    controlIds.forEach((sel) => {
        const el = document.querySelector(sel);
        if (!el) return;
        if (isRoomOwner) {
            el.removeAttribute('disabled');
            if (el.dataset.ownerBound !== '1') {
                el.dataset.ownerBound = '1';
                if (sel === '#rounds' || sel === '#time' || sel === '#probability' || sel === '#customWords') {
                    el.addEventListener('input', () => scheduleSettingsUpdate(220));
                    el.addEventListener('change', updateSettings);
                } else {
                    el.addEventListener('change', updateSettings);
                }
            }
        } else {
            el.setAttribute('disabled', true);
        }
    });

    const cwSection = document.getElementById('customWordsSection');
    const cwWrap = document.getElementById('customWordsWrap');
    const probWrap = document.getElementById('probabilityWrap');
    if (cwSection) cwSection.classList.toggle('d-none', !isRoomOwner);
    if (cwWrap) cwWrap.classList.toggle('d-none', !isRoomOwner);
    if (probWrap) probWrap.classList.toggle('d-none', !isRoomOwner);

    const roleLabel = document.getElementById('lobbyRoleLabel');
    if (roleLabel) {
        const rKey = isRoomOwner ? 'lobby_role_host' : 'lobby_role_guest';
        roleLabel.setAttribute('data-i18n', rKey);
        roleLabel.textContent = tr(rKey);
        roleLabel.classList.toggle('is-host', isRoomOwner);
    }

    const panel = document.getElementById('lobbySettingsPanel');
    if (panel) panel.classList.toggle('is-readonly', !isRoomOwner);

    renderLobbyCategoriesUI();
    updateStartButtonState();
}

function enterLobbyScreen({ gameID, isOwner, settings = {}, isReturnFromGame = false }) {
    window.setGameplayPerfMode(false);
    hideSearchingScreen({ cancelOnServer: false });
    closeAllModals({ keepSearch: true });
    currentPlayModalView = 'mode';
    const isNewRoom = window.currentRoomID !== gameID;
    if (isNewRoom) {
        knownLobbyPlayerIds = new Set();
        lastLobbyPlayers = [];
        if (!isReturnFromGame) {
            lobbyHasCompletedGame = false;
            lobbyLastWinner = null;
        }
    }
    window.currentRoomID = gameID;
    updateLiveRoomBadge(gameID);
    if (isNewRoom && !isReturnFromGame) playAudioSfx('roomJoin');
    setAudioScreen('lobby');

    const codeDisplay = document.getElementById('roomCodeDisplay');
    if (codeDisplay) codeDisplay.textContent = gameID;

    configureLobbyControlsForRole(isOwner);
    applyLobbySettingsUI(settings);
    renderEmptyLobbySlots();
    renderLobbyRematchStrip();

    const landingEl = document.getElementById('landing');
    if (landingEl) landingEl.classList.add('d-none');
    const gameZoneEl = document.getElementById('gameZone');
    if (gameZoneEl) gameZoneEl.classList.add('d-none');
    const gameEndedEl = document.getElementById('gameEnded');
    if (gameEndedEl) gameEndedEl.classList.add('d-none');

    const settingsEl = document.getElementById('settings');
    if (settingsEl) {
        settingsEl.classList.remove('d-none');
        animateCSS('#settings', 'fadeIn');
    }

    const createBtn = document.getElementById('createRoom');
    if (createBtn) createBtn.disabled = false;
}
window.enterLobbyScreen = enterLobbyScreen;

function openGameZone(roomID, onReady) {
    window.setGameplayPerfMode(true);
    hideSearchingScreen({ cancelOnServer: false });
    closeAllModals({ keepSearch: true });
    currentPlayModalView = 'mode';
    lastAutoStartState = { active: false, secondsLeft: 0, minPlayers: 2, playerCount: 0 };
    updateLiveRoomBadge(roomID);

    const landingEl = document.querySelector('#landing');
    if (landingEl) landingEl.classList.add('d-none');

    const settingsEl = document.querySelector('#settings');
    if (settingsEl) settingsEl.classList.add('d-none');

    const gameEndedEl = document.querySelector('#gameEnded');
    if (gameEndedEl) gameEndedEl.classList.add('d-none');

    const gameZoneEl = document.querySelector('#gameZone');
    if (gameZoneEl && gameZoneEl.classList.contains('d-none')) {
        gameZoneEl.classList.remove('d-none');
    }
    setAudioScreen('game');

    ensureCanvasLoaded(() => {
        if (typeof window.resizeCanvas === 'function') {
            window.resizeCanvas();
            setTimeout(window.resizeCanvas, 160);
        }
        if (typeof onReady === 'function') onReady();
    });
}
window.openGameZone = openGameZone;

function scheduleSettingsUpdate(delayMs = 220) {
    if (!isRoomOwner) return;
    clearTimeout(settingsEmitTimer);
    settingsEmitTimer = setTimeout(() => {
        settingsEmitTimer = null;
        updateSettings();
    }, delayMs);
}

/* ── Settings update (Host only) ───────────────────────────────────────── */
function updateSettings(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (!isRoomOwner) return;
    clearTimeout(settingsEmitTimer);
    settingsEmitTimer = null;

    const customWordsEl = document.querySelector('#customWords');
    const probEl = document.querySelector('#probability');
    const maxEl = document.querySelector('#maxPlayers');
    const minEl = document.querySelector('#minPlayers');
    const diffEl = document.querySelector('#difficulty');
    const visEl = document.querySelector('#roomVisibility');

    const isPub = visEl ? visEl.value === 'public' : currentIsPublic;
    const nextMax = maxEl ? (Number(maxEl.value) || 8) : currentMaxPlayers;
    const maxChanged = nextMax !== currentMaxPlayers;
    const visChanged = isPub !== currentIsPublic;

    currentMaxPlayers = nextMax;
    syncLobbyMinPlayersLimit();
    if (minEl) currentMinPlayers = Math.min(currentMaxPlayers, Math.max(2, Number(minEl.value) || 2));
    currentIsPublic = isPub;

    if (maxChanged || visChanged) {
        applyLobbySettingsUI({ maxPlayers: currentMaxPlayers, minPlayers: currentMinPlayers, isPublic: currentIsPublic });
    } else {
        updateStartButtonState();
    }

    const categoriesToEmit = lobbySelectedCategories.length > 0
        ? lobbySelectedCategories.slice()
        : lastValidLobbyCategories.slice();

    socket.emit('settingsUpdate', {
        maxPlayers: currentMaxPlayers,
        minPlayers: currentMinPlayers,
        rounds: document.querySelector('#rounds').value,
        time: document.querySelector('#time').value,
        difficulty: diffEl ? diffEl.value : 'all',
        isPublic: isPub,
        autoStart: isPub,
        customWords: customWordsEl
            ? Array.from(new Set(
                customWordsEl.value
                    .split('\n')
                    .map((w) => w.trim())
                    .filter((w) => w !== ''),
            ))
            : [],
        probability: probEl ? probEl.value : 0,
        language: document.querySelector('#language').value,
        categories: categoriesToEmit,
        hints: document.querySelector('#hints').value,
        wordCount: document.querySelector('#wordCount').value,
    });
}

/* ── Slider & Custom Word Count Readouts ───────────────────────────────── */
function syncProbabilitySliderUI() {
    const probEl = document.getElementById('probability');
    const valEl = document.getElementById('probabilityValue');
    if (!probEl) return;
    const raw = Math.max(0, Math.min(1, Number(probEl.value) || 0));
    const pct = Math.round(raw * 100);
    probEl.style.setProperty('--wkl-pct', `${pct}%`);
    if (valEl) valEl.textContent = `${pct}%`;
}

function syncCustomWordsCountUI() {
    const ta = document.getElementById('customWords');
    const badge = document.getElementById('customWordsCount');
    if (!ta || !badge) return;
    const words = Array.from(new Set(
        ta.value
            .split('\n')
            .map((w) => w.trim())
            .filter((w) => w !== ''),
    ));
    badge.textContent = tr('lobby_words_count', { n: words.length });
}

/* ── Safe SVG builders for Host Crown & Empty Invite Slot ─────────────── */
function createCrownSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M3 18h18v-2H3v2zm0-4h18l1.2-8.4-5.4 4.2L12 4 7.2 9.8 1.8 5.6 3 14z');
    svg.appendChild(path);
    return svg;
}

function createPlusSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M12 5v14M5 12h14');
    svg.appendChild(path);
    return svg;
}

function getSeatColor(id, index) {
    if (!id) return LOBBY_SEAT_COLORS[index % LOBBY_SEAT_COLORS.length];
    let hash = 0;
    for (let i = 0; i < id.length; i += 1) {
        hash = ((hash * 31) + id.charCodeAt(i)) >>> 0;
    }
    return LOBBY_SEAT_COLORS[hash % LOBBY_SEAT_COLORS.length];
}

function flashButtonCopied(btn) {
    if (!btn) return;
    btn.classList.add('is-copied');
    setTimeout(() => btn.classList.remove('is-copied'), 1200);
}

/* ── Lobby player cards, empty animated invite slots & counter ─────────── */
function updateLobbyPlayerCounter() {
    const count = document.querySelectorAll('#playersDiv > .wk-lobby-player:not(.wkl-player-leave)').length;
    const max = Math.max(2, Number(currentMaxPlayers) || 8);
    const badge = document.getElementById('lobbyPlayerCount');
    if (badge) badge.textContent = `${count}/${max}`;

    const fill = document.getElementById('lobbyCapacityFill');
    if (fill) {
        const pct = Math.min(100, Math.max(0, (count / max) * 100));
        fill.style.width = `${pct.toFixed(1)}%`;
        fill.classList.toggle('is-full', count >= max);
    }
}

function updateStartButtonState() {
    const count = document.querySelectorAll('#playersDiv > .wk-lobby-player:not(.wkl-player-leave)').length;
    const minReq = currentIsPublic ? Math.max(2, Number(currentMinPlayers) || 2) : 2;
    const startBtn = document.querySelector('#startGame');
    const hintEl = document.querySelector('#startHintText');
    const minReqEl = document.getElementById('startMinReqText');
    const startBar = document.getElementById('lobbyStartBar');
    const iconWait = document.querySelector('#startStatusIcon .wkl-icon-wait');
    const iconReady = document.querySelector('#startStatusIcon .wkl-icon-ready');
    if (!startBtn) return;

    const hasCategories = !isRoomOwner || lobbySelectedCategories.length > 0;
    const canStart = isRoomOwner && count >= 2 && hasCategories;
    startBtn.disabled = !canStart;
    startBtn.classList.toggle('is-rematch', Boolean(lobbyHasCompletedGame));

    const playIcon = startBtn.querySelector('.wkl-play-icon');
    const replayIcon = startBtn.querySelector('.wkl-replay-icon');
    const labelEl = document.getElementById('startGameLabel') || startBtn.querySelector('span');
    if (playIcon) playIcon.classList.toggle('d-none', Boolean(lobbyHasCompletedGame));
    if (replayIcon) replayIcon.classList.toggle('d-none', !lobbyHasCompletedGame);
    if (labelEl) {
        const btnKey = lobbyHasCompletedGame ? 'btn_play_again' : 'btn_start_game';
        labelEl.setAttribute('data-i18n', btnKey);
        labelEl.textContent = tr(btnKey);
    }

    if (isRoomOwner) {
        if (hintEl) {
            let key = lobbyHasCompletedGame ? 'hint_ready_rematch' : 'hint_ready';
            if (!hasCategories) key = 'cat_none_selected';
            else if (count < 2) key = 'hint_min_players';
            hintEl.setAttribute('data-i18n', key);
            hintEl.textContent = tr(key);
        }
    } else if (hintEl) {
        const waitKey = lobbyHasCompletedGame ? 'hint_wait_host_rematch' : 'hint_wait_host';
        hintEl.setAttribute('data-i18n', waitKey);
        hintEl.textContent = tr(waitKey);
    }

    if (minReqEl) {
        minReqEl.textContent = tr('lobby_min_req', { min: minReq, count: Math.min(count, minReq) });
    }
    if (startBar) startBar.classList.toggle('is-ready', canStart);
    if (iconWait) iconWait.classList.toggle('d-none', canStart);
    if (iconReady) iconReady.classList.toggle('d-none', !canStart);

    renderAutoStartBanner();
    renderLobbyRematchStrip();
}

function renderEmptyLobbySlots() {
    const playersDiv = document.querySelector('#playersDiv');
    if (!playersDiv) return;

    playersDiv.querySelectorAll('.wkl-slot-empty').forEach((el) => el.remove());

    const activeCount = playersDiv.querySelectorAll('.wk-lobby-player:not(.wkl-player-leave)').length;
    const maxSlots = Math.min(12, Math.max(2, Number(currentMaxPlayers) || 8));
    const emptyCount = Math.max(0, maxSlots - activeCount);

    for (let i = 0; i < emptyCount; i += 1) {
        const slot = document.createElement('button');
        slot.type = 'button';
        slot.className = 'wkl-slot-empty';
        slot.style.setProperty('--wkl-slot-delay', `${(i % 6) * 0.25}s`);
        slot.setAttribute('aria-label', tr('btn_copy_link'));

        const iconRing = document.createElement('span');
        iconRing.className = 'wkl-slot-icon';
        iconRing.appendChild(createPlusSvg());

        const label = document.createElement('span');
        label.className = 'wkl-slot-label';
        label.textContent = tr('lobby_slot_invite');

        slot.append(iconRing, label);
        slot.addEventListener('click', async () => {
            menuClick.play();
            const code = window.currentRoomID || '';
            if (!code) return;
            const inviteUrl = `${window.location.origin}/?id=${encodeURIComponent(code)}`;
            await copyToClipboard(inviteUrl);
            showToast(tr('toast_link_copied'), 'success');
        });
        playersDiv.appendChild(slot);
    }
}

function putPlayer(player, index = 0, isNew = false) {
    const playersDiv = document.querySelector('#playersDiv');
    if (!playersDiv) return;

    const card = document.createElement('div');
    card.className = 'wk-lobby-player wkl-player-card';
    if (player.id === socket.id) card.classList.add('is-me');
    if (player.isOwner) card.classList.add('is-host');
    if (isNew) card.classList.add('wkl-player-enter');
    card.id = `lobby-player-${player.id}`;
    card.style.setProperty('--wkl-seat-color', getSeatColor(player.id, index));

    const avatarStage = document.createElement('div');
    avatarStage.className = 'wkl-avatar-stage';

    if (player.isOwner) {
        const crown = document.createElement('span');
        crown.className = 'wkl-host-crown';
        crown.title = tr('lobby_role_host');
        crown.appendChild(createCrownSvg());
        avatarStage.appendChild(crown);
    }

    const avatarRing = document.createElement('div');
    avatarRing.className = 'wkl-avatar-ring';

    const fallback = document.createElement('span');
    fallback.className = 'wkl-avatar-fallback d-none';
    fallback.textContent = (player.name || '?').trim().charAt(0).toUpperCase() || '?';

    const img = document.createElement('img');
    img.src = player.avatar;
    img.alt = player.name;
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
        img.classList.add('d-none');
        fallback.classList.remove('d-none');
    });
    if (isNew && player.id !== socket.id) {
        pop.play();
    }

    avatarRing.append(img, fallback);

    const floorShadow = document.createElement('span');
    floorShadow.className = 'wkl-avatar-shadow';
    floorShadow.setAttribute('aria-hidden', 'true');

    avatarStage.append(avatarRing, floorShadow);

    if (player.id === socket.id) {
        const editBadge = document.createElement('span');
        editBadge.className = 'wkl-avatar-edit-badge';
        editBadge.setAttribute('aria-hidden', 'true');
        editBadge.textContent = '✎';
        avatarStage.appendChild(editBadge);
        card.classList.add('is-editable-me');
        card.setAttribute('role', 'button');
        card.setAttribute('tabindex', '0');
        card.title = tr('btn_change_avatar');
        const openSelfAvatar = () => {
            if (typeof window.openAvatarModal === 'function') {
                window.openAvatarModal({ returnModalId: '' });
            }
        };
        card.addEventListener('click', openSelfAvatar);
        card.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openSelfAvatar();
            }
        });
    }

    const nameEl = document.createElement('span');
    nameEl.className = 'wk-lobby-player-name wkl-player-name';
    nameEl.textContent = player.name;
    nameEl.title = player.name;

    const metaParts = [];
    if (player.isOwner) metaParts.push(tr('lobby_role_host'));
    if (player.id === socket.id) metaParts.push(tr('lobby_you'));
    if (player.inLobby === false) {
        card.classList.add('is-viewing-results');
        metaParts.push(tr('lobby_viewing_results'));
    }

    card.append(avatarStage, nameEl);

    if (metaParts.length > 0) {
        const meta = document.createElement('span');
        meta.className = 'wkl-player-role';
        meta.textContent = metaParts.join(' · ');
        card.appendChild(meta);
    } else {
        const spacer = document.createElement('span');
        spacer.className = 'wkl-player-role wkl-player-role-empty';
        spacer.setAttribute('aria-hidden', 'true');
        spacer.textContent = '\u00A0';
        card.appendChild(spacer);
    }

    playersDiv.appendChild(card);
}

function rebuildPlayersList(players, { skipAnim = false } = {}) {
    const playersDiv = document.querySelector('#playersDiv');
    if (!playersDiv) return;
    const list = Array.isArray(players) ? players : [];
    const hadPrevious = knownLobbyPlayerIds.size > 0;
    const nextIds = new Set(list.map((p) => p.id));

    playersDiv.innerHTML = '';
    list.forEach((player, idx) => {
        const isNew = !skipAnim && (!hadPrevious || !knownLobbyPlayerIds.has(player.id));
        putPlayer(player, idx, isNew);
    });

    knownLobbyPlayerIds = nextIds;
    lastLobbyPlayers = list;

    renderEmptyLobbySlots();
    updateLobbyPlayerCounter();
    updateStartButtonState();
}

/* ── Helper: get & validate active player name ─────────────────────────── */
function requirePlayerName(preferredInputId = 'quickPlayerName') {
    const input = document.getElementById(preferredInputId)
        || document.getElementById('playerName')
        || document.getElementById('invitePlayerName');
    const name = (input ? input.value : my.name || '').trim();
    if (!name) {
        showToast(tr('toast_enter_name'), 'danger');
        if (input) {
            input.focus();
            input.classList.add('wk-input-error');
            setTimeout(() => input.classList.remove('wk-input-error'), 1200);
        }
        return null;
    }
    my.name = name;
    if (typeof window.syncProfileUI === 'function') window.syncProfileUI();
    return name;
}

/* ════════════════════════════════════════════════════════════════════════
   Socket events
   ════════════════════════════════════════════════════════════════════════ */
socket.on('onlineCount', ({ count }) => {
    if (typeof count !== 'number') return;
    const el = document.getElementById('onlineCountVal');
    if (el) el.textContent = String(count);
    const searchEl = document.getElementById('searchOnlineVal');
    if (searchEl) searchEl.textContent = String(count);
});
socket.emit('getOnlineCount');

socket.on('newPrivateRoom', (data) => {
    lobbyHasCompletedGame = false;
    lobbyLastWinner = null;
    lastAutoStartState = { active: false, secondsLeft: 0, minPlayers: (data.settings && data.settings.minPlayers) || 2, playerCount: 1 };
    enterLobbyScreen({
        gameID: data.gameID,
        isOwner: data.isOwner !== false,
        settings: data.settings || {},
    });
});

socket.on('joinedLobby', (data) => {
    lobbyHasCompletedGame = Boolean(data.hasCompletedGame);
    lobbyLastWinner = data.lastWinner || null;
    enterLobbyScreen({
        gameID: data.gameID,
        isOwner: Boolean(data.isOwner),
        settings: data.settings || {},
    });
});

socket.on('returnedToLobby', (data = {}) => {
    if (typeof window.clearReturnLobbyPending === 'function') {
        window.clearReturnLobbyPending();
    }
    lobbyHasCompletedGame = Boolean(data.hasCompletedGame);
    lobbyLastWinner = data.lastWinner || null;
    lastAutoStartState = {
        active: false,
        secondsLeft: 0,
        minPlayers: (data.settings && data.settings.minPlayers) || currentMinPlayers || 2,
        playerCount: Array.isArray(data.players) ? data.players.length : 0,
    };

    enterLobbyScreen({
        gameID: data.gameID || window.currentRoomID,
        isOwner: Boolean(data.isOwner),
        settings: data.settings || {},
        isReturnFromGame: true,
    });

    if (Array.isArray(data.players)) {
        rebuildPlayersList(data.players, { skipAnim: true });
    }
    renderLobbyRematchStrip();
    showToast(tr('toast_returned_lobby'), 'success');
});

socket.on('publicMatchWaiting', (payload = {}) => {
    if (!searchState.active) return;
    if (typeof payload.waitingCount === 'number') {
        searchState.lastWaitingCount = payload.waitingCount;
    }
    if (typeof payload.openPublicRooms === 'number') {
        searchState.lastOpenRooms = payload.openPublicRooms;
    }
    if (payload.filters) {
        searchState.filters = payload.filters;
    }
    renderSearchStats();
    updateSearchTimerUI();
});

socket.on('publicMatchFound', (data) => {
    const wasOnSearchScreen = searchState.active;
    clearSearchTimers();
    searchState.active = false;

    const proceedToLobby = () => {
        showToast(tr('toast_match_found'), 'success');
        enterLobbyScreen({
            gameID: data.gameID,
            isOwner: Boolean(data.isOwner),
            settings: data.settings || {},
        });
    };

    if (wasOnSearchScreen) {
        // Brief polished "Game Found!" confirmation transition into the lobby
        const card = document.getElementById('searchCard');
        if (card) card.classList.add('is-found');
        const globe = document.querySelector('#searchingScreen .wk-core-globe');
        const check = document.querySelector('#searchingScreen .wk-core-check');
        if (globe) globe.classList.add('d-none');
        if (check) check.classList.remove('d-none');
        const title = document.getElementById('searchHeading');
        const sub = document.getElementById('searchSubtitle');
        if (title) title.textContent = tr('search_found_title');
        if (sub) sub.textContent = tr('search_found_subtitle');
        const cancelBtn = document.getElementById('cancelSearchScreenBtn');
        if (cancelBtn) cancelBtn.disabled = true;
        pop.play();

        searchState.transitionTimer = setTimeout(proceedToLobby, 420);
    } else {
        proceedToLobby();
    }
});

socket.on('publicMatchTimeout', () => {
    if (!searchState.active) return;
    const timerEl = document.getElementById('searchTimerText');
    if (timerEl) timerEl.textContent = '01:00';
    const barEl = document.getElementById('searchProgressBar');
    if (barEl) barEl.style.width = '100%';
    showNoGameFoundPopup();
});

socket.on('publicSearchCancelled', () => {
    hideSearchingScreen({ cancelOnServer: false });
});

socket.on('autoStartCountdown', (payload = {}) => {
    const prevSec = lastAutoStartState.secondsLeft;
    lastAutoStartState = {
        active: Boolean(payload.active),
        secondsLeft: Number(payload.secondsLeft) || 0,
        minPlayers: Number(payload.minPlayers) || currentMinPlayers || 2,
        playerCount: Number(payload.playerCount) || 0,
    };
    if (lastAutoStartState.active && lastAutoStartState.secondsLeft > 0 && lastAutoStartState.secondsLeft !== prevSec) {
        playAudioSfx('tick', { rate: lastAutoStartState.secondsLeft <= 2 ? 1.15 : 1 });
    }
    renderAutoStartBanner();
});

socket.on('roomExpired', () => {
    showToast(tr('toast_room_expired'), 'danger');
    showMainMenu();
});

socket.on('updatePlayerList', (players) => rebuildPlayersList(players));

socket.on('ownerChanged', ({ isOwner }) => {
    configureLobbyControlsForRole(Boolean(isOwner));
    if (isOwner) {
        showToast(tr('toast_host_now'), 'success');
    }
});

socket.on('publicRoomsList', (payload = {}) => {
    liveRoomsState.loading = false;
    liveRoomsState.error = false;
    liveRoomsState.rooms = Array.isArray(payload.rooms) ? payload.rooms : [];
    if (liveRoomsState.rooms.length > 0) {
        liveRoomsState.noRoomsOffer = false;
    }
    renderLiveRoomsSection();
});

socket.on('publicRoomsUpdated', (payload = {}) => {
    liveRoomsState.loading = false;
    liveRoomsState.error = false;
    if (Array.isArray(payload.rooms)) {
        liveRoomsState.rooms = payload.rooms;
    }
    if (liveRoomsState.rooms.length > 0) {
        liveRoomsState.noRoomsOffer = false;
    }
    if (isPlayModeDiscoveryVisible()) {
        renderLiveRoomsSection();
    }
});

socket.on('quickJoinNoRooms', (payload = {}) => {
    resetDiscoveryJoinPending();
    liveRoomsState.loading = false;
    liveRoomsState.error = false;
    liveRoomsState.noRoomsOffer = true;
    if (Array.isArray(payload.rooms)) {
        liveRoomsState.rooms = payload.rooms;
    }
    renderLiveRoomsSection();
});

socket.on('roomError', ({ message }) => {
    resetDiscoveryJoinPending();
    if (searchState.active) {
        hideSearchingScreen({ cancelOnServer: false });
        const landing = document.getElementById('landing');
        if (landing) landing.classList.remove('d-none');
    }
    if (message) showToast(message, 'danger');
    const playBtn = document.getElementById('playGame');
    if (playBtn) playBtn.disabled = false;
    const createBtn = document.getElementById('createRoom');
    if (createBtn) createBtn.disabled = false;
    if (isPlayModeDiscoveryVisible()) {
        requestRoomDiscoverySubscribe({ showLoading: false });
        renderLiveRoomsSection();
    }
});

socket.on('roomNotFound', () => {
    resetDiscoveryJoinPending();
    showToast(tr('toast_room_not_found'), 'danger');
    const playBtn = document.getElementById('playGame');
    if (playBtn) playBtn.disabled = false;
    if (isPlayModeDiscoveryVisible()) {
        requestRoomDiscoverySubscribe({ showLoading: false });
        renderLiveRoomsSection();
    }
    if (searchParams.has('id')) {
        setTimeout(() => { showMainMenu(); }, 1800);
    }
});

socket.on('roomFull', ({ maxPlayers }) => {
    resetDiscoveryJoinPending();
    showToast(tr('toast_room_full', { n: maxPlayers }), 'danger');
    const playBtn = document.getElementById('playGame');
    if (playBtn) playBtn.disabled = false;
    if (isPlayModeDiscoveryVisible()) {
        requestRoomDiscoverySubscribe({ showLoading: false });
        renderLiveRoomsSection();
    }
});

socket.on('disconnection', (player) => {
    const lobbyEl = document.querySelector(`#lobby-player-${player.id}`);
    if (lobbyEl) {
        exit.play();
        knownLobbyPlayerIds.delete(player.id);
        lastLobbyPlayers = lastLobbyPlayers.filter((p) => p.id !== player.id);
        lobbyEl.classList.add('wkl-player-leave');
        updateLobbyPlayerCounter();
        updateStartButtonState();
        setTimeout(() => {
            if (lobbyEl.parentNode) lobbyEl.remove();
            renderEmptyLobbySlots();
        }, 210);
    }
});

socket.on('startGame', (payload = {}) => {
    playAudioSfx('gameStart');
    openGameZone(payload.roomID);
    if (typeof window.onGameStarted === 'function') {
        window.onGameStarted(payload);
    }
});

let socketWasDisconnected = false;

function setReconnectBannerVisible(visible) {
    const banner = document.getElementById('wkReconnectBanner');
    if (!banner) return;
    banner.classList.toggle('d-none', !visible);
}

socket.on('disconnect', () => {
    socketWasDisconnected = true;
    clearSearchTimers();
    if (window.currentRoomID) {
        setReconnectBannerVisible(true);
    }
});

socket.on('connect', () => {
    const sid = typeof window.getWkSessionId === 'function' ? window.getWkSessionId() : '';
    if (sid) {
        socket.emit('registerSession', { sessionId: sid });
    }
    socket.emit('getOnlineCount');

    if (socketWasDisconnected) {
        socketWasDisconnected = false;
        if (window.currentRoomID && sid) {
            socket.emit('rejoinRoom', {
                roomID: window.currentRoomID,
                sessionId: sid,
                player: { name: my.name, avatar: my.avatar },
            });
        } else {
            setReconnectBannerVisible(false);
        }
    }
    if (isPlayModeDiscoveryVisible()) {
        requestRoomDiscoverySubscribe({ showLoading: liveRoomsState.rooms.length === 0 });
    }
});

socket.on('rejoinedRoom', (info = {}) => {
    setReconnectBannerVisible(false);
    if (info && info.restored) {
        showToast(tr('reconnected_msg'), 'success');
    }
});

socket.on('rejoinFailed', () => {
    setReconnectBannerVisible(false);
    if (window.currentRoomID) {
        showToast(tr('reconnect_failed_msg'), 'danger');
        showMainMenu();
    }
});

window.addEventListener('beforeunload', () => {
    if (searchState.active) {
        socket.emit('cancelPublicSearch');
    }
    clearSearchTimers();
});

/* ════════════════════════════════════════════════════════════════════════
   DOM Event Bindings — Main Menu, Modals, Searching, Timeout, Lobby
   ════════════════════════════════════════════════════════════════════════ */
function bindMenuEvents() {
    // Main menu buttons
    const map = [
        ['menuPlayBtn', 'playModeModal'],
        ['menuSettingsBtn', 'settingsModal'],
        ['lobbyAudioBtn', 'settingsModal'],
        ['gameAudioBtn', 'settingsModal'],
        ['resultsAudioBtn', 'settingsModal'],
        ['menuTutorialBtn', 'tutorialModal'],
        ['menuAboutBtn', 'aboutModal'],
        ['menuQuitBtn', 'quitModal'],
    ];
    map.forEach(([btnId, modalId]) => {
        const btn = document.getElementById(btnId);
        if (btn) btn.addEventListener('click', () => openModal(modalId));
    });

    // Quick dock buttons inside Choose a Mode popup
    document.querySelectorAll('[data-open-modal]').forEach((btn) => {
        btn.addEventListener('click', () => {
            openModal(btn.getAttribute('data-open-modal'));
        });
    });

    // Close modal buttons (X / Close / Save / Got It / Stay)
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
        btn.addEventListener('click', () => {
            menuClick.play();
            closeAllModals();
        });
    });

    // Click outside card closes modal
    ALL_MODAL_IDS.forEach((id) => {
        const backdrop = document.getElementById(id);
        if (!backdrop) return;
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) closeAllModals();
        });
    });

    // Escape key closes open modal, cancels search screen, or hides language dropdown
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (searchState.active) {
                hideSearchingScreen({ cancelOnServer: true });
                setAudioScreen('menu');
                const landing = document.getElementById('landing');
                if (landing) landing.classList.remove('d-none');
                openModal('playModeModal');
                return;
            }
            closeAllModals();
            const dd = document.getElementById('langDropdown');
            if (dd) dd.classList.add('d-none');
        }
    });

    // Language selector dropdown
    const langBtn = document.getElementById('langMenuBtn');
    const langDropdown = document.getElementById('langDropdown');
    if (langBtn && langDropdown) {
        langBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            menuClick.play();
            const opening = langDropdown.classList.toggle('d-none') === false;
            langBtn.setAttribute('aria-expanded', String(opening));
        });
        langDropdown.querySelectorAll('.wk-lang-option').forEach((opt) => {
            opt.addEventListener('click', () => {
                menuClick.play();
                if (window.wkI18n) window.wkI18n.applyLanguage(opt.dataset.uiLang);
                langDropdown.classList.add('d-none');
                langBtn.setAttribute('aria-expanded', 'false');
            });
        });
        document.addEventListener('click', () => {
            langDropdown.classList.add('d-none');
            langBtn.setAttribute('aria-expanded', 'false');
        });
    }

    const prefLang = document.getElementById('prefUiLang');
    if (prefLang) {
        prefLang.addEventListener('change', () => {
            if (window.wkI18n) window.wkI18n.applyLanguage(prefLang.value);
        });
    }

    // Re-sync dynamic texts when UI language changes
    window.addEventListener('wk:langChanged', () => {
        updateStartButtonState();
        applyLobbySettingsUI({ isPublic: currentIsPublic });
        configureLobbyControlsForRole(isRoomOwner);
        if (lastLobbyPlayers.length > 0) {
            rebuildPlayersList(lastLobbyPlayers, { skipAnim: true });
        } else {
            renderEmptyLobbySlots();
        }
        setPlayModalView(currentPlayModalView);
        const curType = (document.getElementById('createVisibility') || {}).value || 'private';
        setCreateRoomType(curType);
        renderCreateCategoriesUI();
        renderLobbyCategoriesUI();
        refreshMatchFilterSummary();
        if (isPlayModeDiscoveryVisible()) renderLiveRoomsSection();
        if (searchState.active) renderSearchStats();
    });

    // Quick avatar cycle button inside Choose a Mode
    const quickAvatarBtn = document.getElementById('quickAvatarBtn');
    if (quickAvatarBtn) {
        quickAvatarBtn.addEventListener('click', () => {
            menuClick.play();
            if (typeof window.cycleAvatarStyle === 'function') window.cycleAvatarStyle();
        });
    }

    // Collapsible Public Match Filters toggle
    const filterToggle = document.getElementById('matchFilterToggle');
    const filterPanel = document.getElementById('matchFilterPanel');
    if (filterToggle && filterPanel) {
        filterToggle.addEventListener('click', () => {
            menuClick.play();
            const open = filterPanel.classList.toggle('d-none') === false;
            filterToggle.setAttribute('aria-expanded', String(open));
            filterToggle.classList.toggle('is-open', open);
        });
    }
    ['matchLangFilter', 'matchDiffFilter'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', () => {
                refreshMatchFilterSummary();
                liveRoomsState.noRoomsOffer = false;
                if (isPlayModeDiscoveryVisible()) renderLiveRoomsSection();
            });
        }
    });
    refreshMatchFilterSummary();

    // Live Public Room Discovery controls & Quick Join
    const quickJoinBtn = document.getElementById('quickJoinBtn');
    if (quickJoinBtn) {
        quickJoinBtn.addEventListener('click', triggerQuickJoin);
    }

    const refreshLiveRoomsBtn = document.getElementById('refreshLiveRoomsBtn');
    if (refreshLiveRoomsBtn) {
        refreshLiveRoomsBtn.addEventListener('click', () => {
            menuClick.play();
            liveRoomsState.noRoomsOffer = false;
            refreshLiveRoomsBtn.classList.add('is-spinning');
            clearTimeout(liveRoomsState.refreshAnimTimer);
            liveRoomsState.refreshAnimTimer = setTimeout(() => {
                refreshLiveRoomsBtn.classList.remove('is-spinning');
            }, 650);
            requestRoomDiscoverySubscribe({ showLoading: liveRoomsState.rooms.length === 0 });
        });
    }

    const retryLiveRoomsBtn = document.getElementById('retryLiveRoomsBtn');
    if (retryLiveRoomsBtn) {
        retryLiveRoomsBtn.addEventListener('click', () => {
            menuClick.play();
            liveRoomsState.rooms = [];
            requestRoomDiscoverySubscribe({ showLoading: true });
        });
    }

    const clearLiveFiltersBtn = document.getElementById('clearLiveFiltersBtn');
    if (clearLiveFiltersBtn) {
        clearLiveFiltersBtn.addEventListener('click', () => {
            menuClick.play();
            const langEl = document.getElementById('matchLangFilter');
            const diffEl = document.getElementById('matchDiffFilter');
            if (langEl) langEl.value = 'any';
            if (diffEl) diffEl.value = 'all';
            refreshMatchFilterSummary();
            renderLiveRoomsSection();
        });
    }

    ['emptyCreateRoomBtn', 'quickJoinCreateBtn'].forEach((btnId) => {
        const btn = document.getElementById(btnId);
        if (btn) {
            btn.addEventListener('click', () => {
                menuClick.play();
                const name = requirePlayerName('quickPlayerName');
                if (!name) return;
                openCreateRoomFlow('public');
            });
        }
    });

    // Back arrow inside Play modal
    const playBackBtn = document.getElementById('playModalBackBtn');
    if (playBackBtn) {
        playBackBtn.addEventListener('click', () => {
            menuClick.play();
            setPlayModalView('mode');
        });
    }

    // PUBLIC GAME button -> launches full-screen animated 60s Searching screen
    const publicBtn = document.getElementById('choosePublicGameBtn');
    if (publicBtn) {
        publicBtn.addEventListener('click', () => {
            menuClick.play();
            startPublicMatchmaking();
        });
    }

    // Cancel Search button on full-screen searching view
    const cancelSearchScreenBtn = document.getElementById('cancelSearchScreenBtn');
    if (cancelSearchScreenBtn) {
        cancelSearchScreenBtn.addEventListener('click', () => {
            menuClick.play();
            hideSearchingScreen({ cancelOnServer: true });
            setAudioScreen('menu');
            const landing = document.getElementById('landing');
            if (landing) landing.classList.remove('d-none');
            openModal('playModeModal');
        });
    }

    // Timeout Popup ("No Game Found!") actions
    const timeoutCreateBtn = document.getElementById('timeoutCreateRoomBtn');
    if (timeoutCreateBtn) {
        timeoutCreateBtn.addEventListener('click', () => {
            menuClick.play();
            // Pre-select Public Room so players can quickly host a discoverable room (can toggle to Private!)
            openCreateRoomFlow('public');
        });
    }

    const timeoutTryBtn = document.getElementById('timeoutTryAgainBtn');
    if (timeoutTryBtn) {
        timeoutTryBtn.addEventListener('click', () => {
            menuClick.play();
            startPublicMatchmaking(searchState.filters);
        });
    }

    const timeoutBackBtn = document.getElementById('timeoutBackMenuBtn');
    if (timeoutBackBtn) {
        timeoutBackBtn.addEventListener('click', () => {
            menuClick.play();
            showMainMenu();
        });
    }

    const timeoutCloseBtn = document.getElementById('timeoutCloseBtn');
    if (timeoutCloseBtn) {
        timeoutCloseBtn.addEventListener('click', () => {
            menuClick.play();
            showMainMenu();
        });
    }

    // CREATE ROOM mode card -> opens settings form view (Public or Private selectable!)
    const openCreateBtn = document.getElementById('chooseCreateRoomBtn');
    if (openCreateBtn) {
        openCreateBtn.addEventListener('click', () => {
            menuClick.play();
            const name = requirePlayerName('quickPlayerName');
            if (!name) return;
            setCreateRoomType('private');
            syncCreateMinPlayersLimit();
            renderCreateCategoriesUI();
            setPlayModalView('create');
        });
    }

    // Word Category quick actions (Create Room + Waiting Lobby)
    const createCatSelectAll = document.getElementById('createCatSelectAll');
    if (createCatSelectAll) {
        createCatSelectAll.addEventListener('click', () => {
            playAudioSfx('categorySelect');
            createSelectedCategories = ['all'];
            renderCreateCategoriesUI();
        });
    }
    const createCatClearAll = document.getElementById('createCatClearAll');
    if (createCatClearAll) {
        createCatClearAll.addEventListener('click', () => {
            playAudioSfx('categoryUnselect');
            createSelectedCategories = [];
            renderCreateCategoriesUI();
        });
    }
    const createWordLangEl = document.getElementById('createWordLang');
    if (createWordLangEl) {
        createWordLangEl.addEventListener('change', renderCreateCategoriesUI);
    }

    const lobbyCatSelectAll = document.getElementById('lobbyCatSelectAll');
    if (lobbyCatSelectAll) {
        lobbyCatSelectAll.addEventListener('click', () => {
            if (!isRoomOwner) return;
            playAudioSfx('categorySelect');
            lobbySelectedCategories = ['all'];
            lastValidLobbyCategories = ['all'];
            renderLobbyCategoriesUI();
            updateStartButtonState();
            updateSettings();
        });
    }
    const lobbyCatClearAll = document.getElementById('lobbyCatClearAll');
    if (lobbyCatClearAll) {
        lobbyCatClearAll.addEventListener('click', () => {
            if (!isRoomOwner) return;
            playAudioSfx('categoryUnselect');
            lobbySelectedCategories = [];
            renderLobbyCategoriesUI();
            updateStartButtonState();
        });
    }

    // Public Room / Private Room visual selector cards
    document.querySelectorAll('[data-room-type]').forEach((card) => {
        card.addEventListener('click', () => {
            menuClick.play();
            setCreateRoomType(card.getAttribute('data-room-type'));
        });
    });

    const createMaxEl = document.getElementById('createMaxPlayers');
    if (createMaxEl) {
        createMaxEl.addEventListener('change', syncCreateMinPlayersLimit);
    }

    // Create Room form submit
    const createForm = document.getElementById('createRoomView');
    if (createForm) {
        createForm.addEventListener('submit', (e) => {
            e.preventDefault();
            menuClick.play();
            const name = requirePlayerName('quickPlayerName');
            if (!name) return;

            if (createSelectedCategories.length === 0) {
                showToast(tr('toast_select_category'), 'danger');
                const section = document.getElementById('createCategoriesSection');
                if (section) {
                    section.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    animateCSS(section, 'headShake', false);
                }
                return;
            }

            const isPublic = document.getElementById('createVisibility').value === 'public';
            const maxPlayers = Number(document.getElementById('createMaxPlayers').value) || 8;
            const minPlayers = Math.min(maxPlayers, Math.max(2, Number(document.getElementById('createMinPlayers').value) || 2));

            const submitBtn = document.getElementById('createRoom');
            if (submitBtn) submitBtn.disabled = true;

            const payload = {
                name: my.name,
                avatar: my.avatar,
                sessionId: typeof window.getWkSessionId === 'function' ? window.getWkSessionId() : '',
                settings: {
                    maxPlayers,
                    minPlayers,
                    rounds: Number(document.getElementById('createRounds').value) || 3,
                    time: Number(document.getElementById('createTime').value) || 80,
                    difficulty: document.getElementById('createDifficulty').value || 'all',
                    language: document.getElementById('createWordLang').value || 'kurdish',
                    categories: normalizeClientCategories(createSelectedCategories),
                    isPublic,
                    autoStart: isPublic,
                },
            };

            socket.emit(isPublic ? 'hostPublicRoom' : 'newPrivateRoom', payload);
        });
    }

    // Join by room code inside Choose a Mode
    const joinByCodeBtn = document.getElementById('joinByCode');
    const roomCodeInput = document.getElementById('roomCode');
    if (joinByCodeBtn && roomCodeInput) {
        joinByCodeBtn.addEventListener('click', () => {
            menuClick.play();
            const name = requirePlayerName('quickPlayerName');
            if (!name) return;
            const code = roomCodeInput.value.trim().toUpperCase();
            if (!code) {
                showToast(tr('toast_enter_code'), 'danger');
                roomCodeInput.focus();
                return;
            }
            socket.emit('joinRoom', {
                id: code,
                sessionId: typeof window.getWkSessionId === 'function' ? window.getWkSessionId() : '',
                player: { name: my.name, avatar: my.avatar },
            });
        });
        roomCodeInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') joinByCodeBtn.click();
        });
    }

    // Direct invite link join button (/?id=XXXXXX)
    const playGameBtn = document.getElementById('playGame');
    if (playGameBtn && searchParams.has('id')) {
        playGameBtn.addEventListener('click', () => {
            menuClick.play();
            const name = requirePlayerName('invitePlayerName');
            if (!name) return;
            playGameBtn.disabled = true;
            const code = searchParams.get('id').trim();
            window.currentRoomID = code;
            socket.emit('joinRoom', {
                id: code,
                sessionId: typeof window.getWkSessionId === 'function' ? window.getWkSessionId() : '',
                player: { name: my.name, avatar: my.avatar },
            });
        });
    }

    // Start game button in Lobby
    const startGameBtn = document.getElementById('startGame');
    if (startGameBtn) {
        startGameBtn.addEventListener('click', () => {
            if (!isRoomOwner) return;
            if (lobbySelectedCategories.length === 0) {
                showToast(tr('toast_select_category'), 'danger');
                return;
            }
            const count = document.querySelectorAll('#playersDiv > .wk-lobby-player').length;
            if (count < 2) {
                showToast(tr('toast_min_players'), 'danger');
                return;
            }
            menuClick.play();
            startGameBtn.disabled = true;
            socket.emit(lobbyHasCompletedGame ? 'playAgain' : 'startGame');
        });
    }

    // Leave lobby back to Main Menu
    const leaveLobbyBtn = document.getElementById('leaveLobbyBtn');
    if (leaveLobbyBtn) {
        leaveLobbyBtn.addEventListener('click', () => {
            menuClick.play();
            socket.emit('leaveRoom');
            showMainMenu();
        });
    }

    // Copy Room Code, Copy Invite Link & Share Invitation
    const triggerCopyRoomCode = async (flashEl) => {
        menuClick.play();
        const code = window.currentRoomID || (document.getElementById('roomCodeDisplay') || {}).textContent || '';
        if (!code || code === '------') return;
        await copyToClipboard(code);
        flashButtonCopied(flashEl);
        showToast(tr('toast_code_copied'), 'success');
    };

    const copyCodeBtn = document.getElementById('copyCodeBtn');
    if (copyCodeBtn) {
        copyCodeBtn.addEventListener('click', () => triggerCopyRoomCode(copyCodeBtn));
    }

    const roomCodeTapBtn = document.getElementById('roomCodeTapBtn');
    if (roomCodeTapBtn) {
        roomCodeTapBtn.addEventListener('click', () => triggerCopyRoomCode(copyCodeBtn || roomCodeTapBtn));
    }

    const copyLinkBtn = document.getElementById('copyLinkBtn');
    if (copyLinkBtn) {
        copyLinkBtn.addEventListener('click', async () => {
            menuClick.play();
            const code = window.currentRoomID || '';
            if (!code) return;
            const inviteUrl = `${window.location.origin}/?id=${encodeURIComponent(code)}`;
            await copyToClipboard(inviteUrl);
            flashButtonCopied(copyLinkBtn);
            showToast(tr('toast_link_copied'), 'success');
        });
    }

    const shareInviteBtn = document.getElementById('shareInviteBtn');
    if (shareInviteBtn) {
        shareInviteBtn.addEventListener('click', async () => {
            menuClick.play();
            const code = window.currentRoomID || '';
            if (!code) return;
            const inviteUrl = `${window.location.origin}/?id=${encodeURIComponent(code)}`;
            const text = tr('share_text', { code });

            if (navigator.share && typeof navigator.share === 'function') {
                try {
                    await navigator.share({
                        title: 'WenaKesh',
                        text,
                        url: inviteUrl,
                    });
                    return;
                } catch (err) {
                    if (err && err.name === 'AbortError') return;
                    // Fall back to copying formatted invitation text
                }
            }
            await copyToClipboard(`${text}\n${inviteUrl}`);
            flashButtonCopied(shareInviteBtn);
            showToast(tr('toast_invite_shared'), 'success');
        });
    }

    // Room Settings shortcut button in header (expands + smoothly scrolls + highlights panel)
    const settingsShortcutBtn = document.getElementById('lobbySettingsShortcutBtn');
    const settingsPanelEl = document.getElementById('lobbySettingsPanel');
    const settingsBodyEl = document.getElementById('lobbySettingsBody');
    const toggleSettingsBtn = document.getElementById('toggleLobbySettingsBtn');

    if (toggleSettingsBtn && settingsBodyEl) {
        const setSettingsCollapsed = (collapsed) => {
            settingsBodyEl.classList.toggle('is-collapsed', collapsed);
            toggleSettingsBtn.setAttribute('aria-expanded', String(!collapsed));
            toggleSettingsBtn.classList.toggle('is-collapsed', collapsed);
        };
        toggleSettingsBtn.addEventListener('click', () => {
            menuClick.play();
            setSettingsCollapsed(!settingsBodyEl.classList.contains('is-collapsed'));
        });
        if (settingsShortcutBtn && settingsPanelEl) {
            settingsShortcutBtn.addEventListener('click', () => {
                menuClick.play();
                setSettingsCollapsed(false);
                settingsPanelEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
                settingsPanelEl.classList.remove('is-highlighted');
                // Trigger reflow so repeat shortcut clicks replay highlight
                void settingsPanelEl.offsetWidth;
                settingsPanelEl.classList.add('is-highlighted');
                setTimeout(() => settingsPanelEl.classList.remove('is-highlighted'), 950);
            });
        }
    }

    // Live Custom Word slider readout & word counter
    const probSlider = document.getElementById('probability');
    if (probSlider) {
        probSlider.addEventListener('input', syncProbabilitySliderUI);
        syncProbabilitySliderUI();
    }
    const customWordsArea = document.getElementById('customWords');
    if (customWordsArea) {
        customWordsArea.addEventListener('input', syncCustomWordsCountUI);
        syncCustomWordsCountUI();
    }

    // Quit confirmation
    const confirmQuitBtn = document.getElementById('confirmQuitBtn');
    if (confirmQuitBtn) {
        confirmQuitBtn.addEventListener('click', () => {
            menuClick.play();
            const ask = document.getElementById('quitAskView');
            const bye = document.getElementById('quitByeView');
            if (ask) ask.classList.add('d-none');
            if (bye) bye.classList.remove('d-none');
        });
    }
    const returnFromQuitBtn = document.getElementById('returnFromQuitBtn');
    if (returnFromQuitBtn) {
        returnFromQuitBtn.addEventListener('click', () => {
            menuClick.play();
            closeAllModals();
        });
    }

    // Word language change updates category word counts
    const langSelect = document.querySelector('#language');
    if (langSelect) {
        langSelect.addEventListener('change', () => {
            language = langSelect.value === 'english' ? 'english' : 'kurdish';
            renderLobbyCategoriesUI();
        });
        langSelect.addEventListener('input', function () {
            language = this.value === 'english' ? 'english' : 'kurdish';
            renderLobbyCategoriesUI();
        });
    }

    // Initialize default Create Room card & category selection state
    setCreateRoomType('private');
    syncCreateMinPlayersLimit();
    renderCreateCategoriesUI();
    renderLobbyCategoriesUI();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindMenuEvents);
} else {
    bindMenuEvents();
}
