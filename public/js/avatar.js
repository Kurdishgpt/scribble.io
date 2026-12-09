/* eslint-disable no-unused-vars */
(function initSessionAndSocket() {
    function generateSessionId() {
        if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
            const bytes = new Uint8Array(12);
            window.crypto.getRandomValues(bytes);
            return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
        }
        return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    }

    function getWkSessionId() {
        try {
            let sid = sessionStorage.getItem('wk_session_id');
            if (!sid || !/^[a-zA-Z0-9_-]{4,64}$/.test(sid)) {
                sid = generateSessionId();
                sessionStorage.setItem('wk_session_id', sid);
            }
            return sid;
        } catch (_) {
            if (!window._wkMemorySessionId) {
                window._wkMemorySessionId = generateSessionId();
            }
            return window._wkMemorySessionId;
        }
    }
    window.getWkSessionId = getWkSessionId;

    if (typeof window.socket === 'undefined') {
        window.socket = io({
            auth: { sessionId: getWkSessionId() },
            reconnectionDelay: 600,
            reconnectionDelayMax: 4000,
        });
    }
}());

const AVATAR_STYLES = ['Bottts', 'Fun-emoji', 'Adventurer', 'Pixel-art', 'Thumbs'];
const baseURL = 'https://api.dicebear.com/9.x';

function safeStorageGet(key, fallback) {
    try {
        const val = localStorage.getItem(key);
        return val === null ? fallback : val;
    } catch (_) {
        return fallback;
    }
}

function safeStorageSet(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch (_) {
        // Ignore quota / private browsing errors
    }
}

const savedName = safeStorageGet('name', '');
const savedStyle = safeStorageGet('avatar_style', 'Bottts');
const savedBg = safeStorageGet('avatar_bg', '#FFFFFF');

function buildAvatarUrl(styleVal, bgVal, nameVal) {
    const sprite = (styleVal || 'Bottts').toLowerCase();
    const color = (bgVal || '#FFFFFF').replace('#', '');
    const seed = (nameVal || '').trim() || 'default';
    return `${baseURL}/${sprite}/svg?seed=${encodeURIComponent(seed)}&backgroundColor=${encodeURIComponent(color)}`;
}

const my = {
    name: savedName,
    style: savedStyle,
    bgColor: savedBg,
    avatar: safeStorageGet('avatar', '') || buildAvatarUrl(savedStyle, savedBg, savedName),
};
window.my = my;

let avatarCommitTimer = null;

function commitProfilePersistenceAndImages(skipInputEl = null) {
    const url = buildAvatarUrl(my.style, my.bgColor, my.name);
    my.avatar = url;
    safeStorageSet('name', my.name);
    safeStorageSet('avatar_style', my.style);
    safeStorageSet('avatar_bg', my.bgColor);
    safeStorageSet('avatar', url);

    ['playerName', 'quickPlayerName', 'invitePlayerName'].forEach((id) => {
        const el = document.getElementById(id);
        if (el && el !== skipInputEl && el.value !== my.name) {
            el.value = my.name;
        }
    });

    ['style', 'inviteStyle'].forEach((id) => {
        const el = document.getElementById(id);
        if (el && el.value !== my.style) el.value = my.style;
    });

    ['bgColor', 'inviteBgColor'].forEach((id) => {
        const el = document.getElementById(id);
        if (el && el.value.toLowerCase() !== my.bgColor.toLowerCase()) el.value = my.bgColor;
    });

    ['avatar', 'quickAvatarImg', 'inviteAvatar'].forEach((id) => {
        const img = document.getElementById(id);
        if (img && img.src !== url) img.src = url;
    });
}

function syncProfileUI(skipInputEl = null, { immediate = true } = {}) {
    if (immediate) {
        clearTimeout(avatarCommitTimer);
        avatarCommitTimer = null;
        commitProfilePersistenceAndImages(skipInputEl);
        return;
    }

    // While actively typing: mirror text fields smoothly and debounce localStorage + DiceBear SVG fetches
    ['playerName', 'quickPlayerName', 'invitePlayerName'].forEach((id) => {
        const el = document.getElementById(id);
        if (el && el !== skipInputEl && el.value !== my.name) {
            el.value = my.name;
        }
    });

    clearTimeout(avatarCommitTimer);
    avatarCommitTimer = setTimeout(() => {
        avatarCommitTimer = null;
        commitProfilePersistenceAndImages(skipInputEl);
    }, 180);
}
window.syncProfileUI = syncProfileUI;

window.cycleAvatarStyle = function cycleAvatarStyle() {
    const idx = AVATAR_STYLES.findIndex((s) => s.toLowerCase() === my.style.toLowerCase());
    my.style = AVATAR_STYLES[(idx + 1) % AVATAR_STYLES.length];
    syncProfileUI(null, { immediate: true });
};

function bindAvatarControls() {
    syncProfileUI(null, { immediate: true });

    ['playerName', 'quickPlayerName', 'invitePlayerName'].forEach((id) => {
        const input = document.getElementById(id);
        if (!input) return;
        input.value = my.name;
        input.addEventListener('input', () => {
            my.name = input.value;
            syncProfileUI(input, { immediate: false });
        });
    });

    ['style', 'inviteStyle'].forEach((id) => {
        const sel = document.getElementById(id);
        if (!sel) return;
        sel.value = my.style;
        sel.addEventListener('change', () => {
            my.style = sel.value;
            syncProfileUI(null, { immediate: true });
        });
    });

    ['bgColor', 'inviteBgColor'].forEach((id) => {
        const col = document.getElementById(id);
        if (!col) return;
        col.value = my.bgColor;
        col.addEventListener('input', () => {
            my.bgColor = col.value;
            syncProfileUI(null, { immediate: false });
        });
        col.addEventListener('change', () => {
            my.bgColor = col.value;
            syncProfileUI(null, { immediate: true });
        });
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindAvatarControls);
} else {
    bindAvatarControls();
}

const settings = document.createElement('script');
const game = document.createElement('script');
settings.async = false;
game.async = false;
settings.src = 'js/settings.js';
game.src = 'js/game.js';
document.body.append(settings, game);
