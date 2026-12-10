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
        if (typeof io === 'function') {
            window.socket = io({
                auth: { sessionId: getWkSessionId() },
                reconnectionDelay: 600,
                reconnectionDelayMax: 4000,
            });
        } else {
            window.socket = {
                connected: false,
                id: null,
                on: function () {},
                off: function () {},
                emit: function () {},
                connect: function () {},
            };
        }
    }
}());

const ANIMAL_AVATAR_IDS = [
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

const ANIMAL_AVATARS = ANIMAL_AVATAR_IDS.map((id) => ({
    id,
    src: `images/avatars/${id}.svg`,
    key: `animal_${id}`,
    fallback: id.charAt(0).toUpperCase() + id.slice(1),
}));

window.WK_ANIMAL_AVATARS = ANIMAL_AVATARS;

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
        localStorage.setItem(key, String(value));
    } catch (_) {
        // Ignore quota / private browsing errors
    }
}

function extractAnimalId(val) {
    if (typeof val !== 'string') return '';
    const clean = val.trim().toLowerCase();
    if (ANIMAL_AVATAR_IDS.includes(clean)) return clean;
    const match = clean.match(/images\/avatars\/([a-z0-9-]+)\.svg/);
    if (match && ANIMAL_AVATAR_IDS.includes(match[1])) return match[1];
    return '';
}

function buildAnimalAvatarUrl(animalId) {
    const id = extractAnimalId(animalId) || 'bear';
    return `images/avatars/${id}.svg`;
}

function getAnimalDisplayName(animalId) {
    const id = extractAnimalId(animalId) || 'bear';
    const meta = ANIMAL_AVATARS.find((a) => a.id === id) || ANIMAL_AVATARS[0];
    if (window.wkI18n && typeof window.wkI18n.t === 'function') {
        const translated = window.wkI18n.t(meta.key);
        if (translated && translated !== meta.key) return translated;
    }
    return meta.fallback;
}

const savedName = safeStorageGet('name', '');
const savedAnimal = extractAnimalId(safeStorageGet('avatar_animal', ''))
    || extractAnimalId(safeStorageGet('avatar', ''))
    || 'bear';

const my = {
    name: savedName,
    animal: savedAnimal,
    avatar: buildAnimalAvatarUrl(savedAnimal),
};
window.my = my;

/* ════════════════════════════════════════════════════════════════════════
   PREFERENCES MANAGER (Vibration, Animations, Reduce Motion, Names, Theme)
   ════════════════════════════════════════════════════════════════════════ */
(function initPreferencesManager() {
    const KEYS = {
        theme: 'wk_theme',
        vibration: 'wk_vibration',
        animations: 'wk_animations',
        reduceMotion: 'wk_reduce_motion',
        showNames: 'wk_show_names',
    };

    const state = {
        theme: safeStorageGet(KEYS.theme, 'light') === 'dark' ? 'dark' : 'light',
        vibration: safeStorageGet(KEYS.vibration, '1') !== '0',
        animations: safeStorageGet(KEYS.animations, '1') !== '0',
        reduceMotion: safeStorageGet(KEYS.reduceMotion, '0') === '1',
        showNames: safeStorageGet(KEYS.showNames, '1') !== '0',
    };

    function playPrefSfx(name = 'click') {
        if (window.wkAudio && typeof window.wkAudio.playSfx === 'function') {
            window.wkAudio.playSfx(name);
        }
    }

    function applyClassesToDom() {
        const targets = [document.documentElement, document.body].filter(Boolean);
        targets.forEach((el) => {
            el.classList.toggle('wk-dark', state.theme === 'dark');
            el.classList.toggle('wk-no-animations', !state.animations);
            el.classList.toggle('wk-reduce-motion', state.reduceMotion);
            el.classList.toggle('wk-hide-player-names', !state.showNames);
        });
        if (document.documentElement) {
            document.documentElement.setAttribute('data-theme', state.theme);
        }
        if (window.WenaKeshHost && typeof window.WenaKeshHost.setTheme === 'function') {
            try {
                window.WenaKeshHost.setTheme(state.theme);
            } catch (_) {}
        }
    }

    function setSwitchState(id, isOn) {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.toggle('is-on', Boolean(isOn));
        el.setAttribute('aria-checked', String(Boolean(isOn)));
    }

    function syncPrefsUI() {
        applyClassesToDom();
        setSwitchState('prefVibrationSwitch', state.vibration);
        setSwitchState('prefAnimationsSwitch', state.animations);
        setSwitchState('prefReduceMotionSwitch', state.reduceMotion);
        setSwitchState('prefShowNamesSwitch', state.showNames);

        document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
            const active = btn.dataset.themeChoice === state.theme;
            btn.classList.toggle('is-selected', active);
            btn.setAttribute('aria-checked', String(active));
        });
    }

    function vibrate(pattern = 14) {
        if (!state.vibration) return false;
        try {
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                return navigator.vibrate(pattern);
            }
        } catch (_) {}
        return false;
    }
    window.wkVibrate = vibrate;

    function setTheme(theme) {
        state.theme = theme === 'dark' ? 'dark' : 'light';
        safeStorageSet(KEYS.theme, state.theme);
        syncPrefsUI();
        playPrefSfx('click');
        vibrate(12);
    }

    function setVibration(enabled) {
        state.vibration = Boolean(enabled);
        safeStorageSet(KEYS.vibration, state.vibration ? '1' : '0');
        syncPrefsUI();
        playPrefSfx('click');
        if (state.vibration) vibrate(18);
    }

    function setAnimations(enabled) {
        state.animations = Boolean(enabled);
        safeStorageSet(KEYS.animations, state.animations ? '1' : '0');
        syncPrefsUI();
        playPrefSfx('click');
        vibrate(12);
    }

    function setReduceMotion(enabled) {
        state.reduceMotion = Boolean(enabled);
        safeStorageSet(KEYS.reduceMotion, state.reduceMotion ? '1' : '0');
        syncPrefsUI();
        playPrefSfx('click');
        vibrate(12);
    }

    function setShowNames(enabled) {
        state.showNames = Boolean(enabled);
        safeStorageSet(KEYS.showNames, state.showNames ? '1' : '0');
        syncPrefsUI();
        playPrefSfx('click');
        vibrate(12);
    }

    function isReducedMotion() {
        const osReduced = typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        return !state.animations || state.reduceMotion || osReduced;
    }

    function resetAll() {
        state.theme = 'light';
        state.vibration = true;
        state.animations = true;
        state.reduceMotion = false;
        state.showNames = true;

        safeStorageSet(KEYS.theme, 'light');
        safeStorageSet(KEYS.vibration, '1');
        safeStorageSet(KEYS.animations, '1');
        safeStorageSet(KEYS.reduceMotion, '0');
        safeStorageSet(KEYS.showNames, '1');

        syncPrefsUI();

        if (window.wkAudio && typeof window.wkAudio.resetDefaults === 'function') {
            window.wkAudio.resetDefaults();
        }
        if (window.wkI18n && typeof window.wkI18n.applyLanguage === 'function') {
            window.wkI18n.applyLanguage('en');
        }

        vibrate([15, 25, 15]);
        if (typeof window.showToast === 'function') {
            const msg = window.wkI18n ? window.wkI18n.t('toast_settings_reset') : 'Settings reset to defaults!';
            window.showToast(msg, 'success');
        }
    }

    window.wkPrefs = {
        getTheme: () => state.theme,
        setTheme,
        isVibrationOn: () => state.vibration,
        setVibration,
        isAnimationsOn: () => state.animations,
        setAnimations,
        isReduceMotionOn: () => state.reduceMotion,
        setReduceMotion,
        isShowNamesOn: () => state.showNames,
        setShowNames,
        isReducedMotion,
        vibrate,
        syncUI: syncPrefsUI,
        resetAll,
    };

    applyClassesToDom();

    function bindPreferencesControls() {
        syncPrefsUI();

        const vibBtn = document.getElementById('prefVibrationSwitch');
        if (vibBtn) vibBtn.addEventListener('click', () => setVibration(!state.vibration));

        const animBtn = document.getElementById('prefAnimationsSwitch');
        if (animBtn) animBtn.addEventListener('click', () => setAnimations(!state.animations));

        const motionBtn = document.getElementById('prefReduceMotionSwitch');
        if (motionBtn) motionBtn.addEventListener('click', () => setReduceMotion(!state.reduceMotion));

        const namesBtn = document.getElementById('prefShowNamesSwitch');
        if (namesBtn) namesBtn.addEventListener('click', () => setShowNames(!state.showNames));

        document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
            btn.addEventListener('click', () => setTheme(btn.dataset.themeChoice));
        });

        document.querySelectorAll('[data-lang-choice]').forEach((btn) => {
            btn.addEventListener('click', () => {
                playPrefSfx('click');
                vibrate(12);
                if (window.wkI18n && typeof window.wkI18n.applyLanguage === 'function') {
                    window.wkI18n.applyLanguage(btn.dataset.langChoice);
                }
            });
        });

        const resetBtn = document.getElementById('resetSettingsBtn');
        if (resetBtn) {
            resetBtn.addEventListener('click', () => {
                resetAll();
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindPreferencesControls);
    } else {
        bindPreferencesControls();
    }
}());

/* ════════════════════════════════════════════════════════════════════════
   PROFILE PERSISTENCE & ANIMAL AVATAR CUSTOMIZATION MODAL
   ════════════════════════════════════════════════════════════════════════ */
let avatarCommitTimer = null;
let profileEmitTimer = null;
let pendingAvatarAnimal = my.animal;
let avatarReturnModalId = '';

function emitLiveProfileUpdate() {
    if (!window.socket || !window.currentRoomID) return;
    try {
        window.socket.emit('updateProfile', {
            avatar: my.avatar,
            name: (my.name || '').trim(),
        });
    } catch (_) {}
}

function scheduleLiveProfileUpdate(delayMs = 260) {
    if (!window.socket || !window.currentRoomID) return;
    clearTimeout(profileEmitTimer);
    profileEmitTimer = setTimeout(() => {
        profileEmitTimer = null;
        emitLiveProfileUpdate();
    }, delayMs);
}

function commitProfilePersistenceAndImages(skipInputEl = null, { syncRoom = false } = {}) {
    my.animal = extractAnimalId(my.animal) || 'bear';
    const url = buildAnimalAvatarUrl(my.animal);
    my.avatar = url;

    safeStorageSet('name', my.name);
    safeStorageSet('avatar_animal', my.animal);
    safeStorageSet('avatar', url);

    ['playerName', 'quickPlayerName', 'invitePlayerName'].forEach((id) => {
        const el = document.getElementById(id);
        if (el && el !== skipInputEl && el.value !== my.name) {
            el.value = my.name;
        }
    });

    ['avatar', 'quickAvatarImg', 'inviteAvatar'].forEach((id) => {
        const img = document.getElementById(id);
        if (img && img.getAttribute('src') !== url) {
            img.src = url;
        }
    });

    const animalLabel = getAnimalDisplayName(my.animal);
    const settingsAnimalEl = document.getElementById('settingsAnimalName');
    if (settingsAnimalEl) settingsAnimalEl.textContent = animalLabel;
    const inviteAnimalEl = document.getElementById('inviteAnimalLabel');
    if (inviteAnimalEl) inviteAnimalEl.textContent = animalLabel;

    if (syncRoom) {
        emitLiveProfileUpdate();
    }
}

function syncProfileUI(skipInputEl = null, { immediate = true, syncRoom = false } = {}) {
    if (immediate) {
        clearTimeout(avatarCommitTimer);
        avatarCommitTimer = null;
        commitProfilePersistenceAndImages(skipInputEl, { syncRoom });
        return;
    }

    ['playerName', 'quickPlayerName', 'invitePlayerName'].forEach((id) => {
        const el = document.getElementById(id);
        if (el && el !== skipInputEl && el.value !== my.name) {
            el.value = my.name;
        }
    });

    clearTimeout(avatarCommitTimer);
    avatarCommitTimer = setTimeout(() => {
        avatarCommitTimer = null;
        commitProfilePersistenceAndImages(skipInputEl, { syncRoom });
    }, 180);
}
window.syncProfileUI = syncProfileUI;

window.cycleAvatarStyle = function cycleAvatarStyle() {
    if (typeof window.openAvatarModal === 'function') {
        window.openAvatarModal({ returnModalId: 'playModeModal' });
    }
};

function updateAvatarPreviewStage(animalId) {
    const id = extractAnimalId(animalId) || 'bear';
    const url = buildAnimalAvatarUrl(id);
    const previewImg = document.getElementById('avatarPreviewImg');
    if (previewImg && previewImg.getAttribute('src') !== url) {
        previewImg.src = url;
        previewImg.alt = getAnimalDisplayName(id);
    }
    const nameEl = document.getElementById('avatarPreviewName');
    if (nameEl) nameEl.textContent = getAnimalDisplayName(id);

    const playerEl = document.getElementById('avatarPreviewPlayerName');
    if (playerEl) {
        const defaultName = window.wkI18n ? window.wkI18n.t('player_default_name') : 'Player';
        playerEl.textContent = (my.name || '').trim() || defaultName;
    }
}

function createAvatarCheckSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '3.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const poly = document.createElementNS(ns, 'polyline');
    poly.setAttribute('points', '20 6 9 17 4 12');
    svg.appendChild(poly);
    return svg;
}

function renderAnimalAvatarGrid() {
    const grid = document.getElementById('animalAvatarGrid');
    if (!grid) return;

    grid.innerHTML = '';
    const activeId = extractAnimalId(pendingAvatarAnimal) || my.animal || 'bear';

    ANIMAL_AVATARS.forEach((animal) => {
        const isSelected = animal.id === activeId;
        const label = getAnimalDisplayName(animal.id);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'wk-animal-option';
        if (isSelected) btn.classList.add('is-selected');
        btn.dataset.animalId = animal.id;
        btn.setAttribute('role', 'radio');
        btn.setAttribute('aria-checked', String(isSelected));
        btn.setAttribute('aria-label', label);

        const ring = document.createElement('span');
        ring.className = 'wk-animal-ring';

        const img = document.createElement('img');
        img.src = animal.src;
        img.alt = label;
        img.loading = 'lazy';

        const check = document.createElement('span');
        check.className = 'wk-animal-check';
        check.setAttribute('aria-hidden', 'true');
        check.appendChild(createAvatarCheckSvg());

        ring.append(img, check);

        const nameSpan = document.createElement('span');
        nameSpan.className = 'wk-animal-name';
        nameSpan.textContent = label;

        btn.append(ring, nameSpan);

        btn.addEventListener('click', () => {
            pendingAvatarAnimal = animal.id;
            if (window.wkAudio && typeof window.wkAudio.playSfx === 'function') {
                window.wkAudio.playSfx('click');
            }
            if (typeof window.wkVibrate === 'function') {
                window.wkVibrate(12);
            }
            grid.querySelectorAll('.wk-animal-option').forEach((card) => {
                const selected = card.dataset.animalId === animal.id;
                card.classList.toggle('is-selected', selected);
                card.setAttribute('aria-checked', String(selected));
            });
            updateAvatarPreviewStage(animal.id);
        });

        grid.appendChild(btn);
    });

    updateAvatarPreviewStage(activeId);
}

function closeAvatarModalAndReturn({ confirmed = false } = {}) {
    const avatarModal = document.getElementById('avatarModal');
    if (avatarModal) avatarModal.classList.add('d-none');

    if (confirmed) {
        my.animal = extractAnimalId(pendingAvatarAnimal) || my.animal || 'bear';
        syncProfileUI(null, { immediate: true, syncRoom: true });

        if (window.wkAudio && typeof window.wkAudio.playSfx === 'function') {
            window.wkAudio.playSfx('categorySelect');
        }
        if (typeof window.wkVibrate === 'function') {
            window.wkVibrate([14, 28, 16]);
        }
        if (typeof window.showToast === 'function') {
            const msg = window.wkI18n ? window.wkI18n.t('toast_avatar_updated') : 'Avatar updated!';
            window.showToast(msg, 'success');
        }
    }

    const retId = avatarReturnModalId;
    avatarReturnModalId = '';

    if (retId && typeof window.openModal === 'function') {
        window.openModal(retId);
    } else {
        const menuStack = document.getElementById('mainMenuButtons');
        if (menuStack) menuStack.classList.remove('wk-dimmed');
    }
}

window.openAvatarModal = function openAvatarModal({ returnModalId = '' } = {}) {
    if (window.wkAudio && typeof window.wkAudio.playSfx === 'function') {
        window.wkAudio.playSfx('click');
    }
    if (typeof window.wkVibrate === 'function') {
        window.wkVibrate(10);
    }

    avatarReturnModalId = returnModalId || '';
    pendingAvatarAnimal = my.animal || 'bear';

    ['playModeModal', 'settingsModal', 'tutorialModal', 'aboutModal', 'quitModal', 'noGameFoundModal'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.classList.add('d-none');
    });

    const backBtn = document.getElementById('avatarModalBackBtn');
    if (backBtn) backBtn.classList.toggle('d-none', !avatarReturnModalId);

    renderAnimalAvatarGrid();

    const modal = document.getElementById('avatarModal');
    if (modal) modal.classList.remove('d-none');

    const menuStack = document.getElementById('mainMenuButtons');
    if (menuStack) menuStack.classList.add('wk-dimmed');
};

function bindAvatarControls() {
    syncProfileUI(null, { immediate: true, syncRoom: false });

    ['playerName', 'quickPlayerName', 'invitePlayerName'].forEach((id) => {
        const input = document.getElementById(id);
        if (!input) return;
        input.value = my.name;
        input.addEventListener('input', () => {
            my.name = input.value;
            syncProfileUI(input, { immediate: false, syncRoom: false });
            scheduleLiveProfileUpdate(320);
        });
        input.addEventListener('change', () => {
            my.name = input.value;
            syncProfileUI(input, { immediate: true, syncRoom: true });
        });
    });

    const openFromSettings = () => window.openAvatarModal({ returnModalId: 'settingsModal' });
    const settingsAvatarBtn = document.getElementById('settingsAvatarBtn');
    if (settingsAvatarBtn) settingsAvatarBtn.addEventListener('click', openFromSettings);

    const openAvatarModalBtn = document.getElementById('openAvatarModalBtn');
    if (openAvatarModalBtn) openAvatarModalBtn.addEventListener('click', openFromSettings);

    const openFromInvite = () => window.openAvatarModal({ returnModalId: '' });
    const inviteAvatarBtn = document.getElementById('inviteAvatarBtn');
    if (inviteAvatarBtn) inviteAvatarBtn.addEventListener('click', openFromInvite);
    const inviteChooseAvatarBtn = document.getElementById('inviteChooseAvatarBtn');
    if (inviteChooseAvatarBtn) inviteChooseAvatarBtn.addEventListener('click', openFromInvite);

    const confirmBtn = document.getElementById('confirmAvatarBtn');
    if (confirmBtn) {
        confirmBtn.addEventListener('click', () => closeAvatarModalAndReturn({ confirmed: true }));
    }

    const cancelBtn = document.getElementById('cancelAvatarBtn');
    if (cancelBtn) {
        cancelBtn.addEventListener('click', () => {
            if (window.wkAudio && typeof window.wkAudio.playSfx === 'function') {
                window.wkAudio.playSfx('click');
            }
            closeAvatarModalAndReturn({ confirmed: false });
        });
    }

    const backBtn = document.getElementById('avatarModalBackBtn');
    if (backBtn) {
        backBtn.addEventListener('click', () => {
            if (window.wkAudio && typeof window.wkAudio.playSfx === 'function') {
                window.wkAudio.playSfx('click');
            }
            closeAvatarModalAndReturn({ confirmed: false });
        });
    }

    window.addEventListener('wk:langChanged', () => {
        const settingsAnimalEl = document.getElementById('settingsAnimalName');
        if (settingsAnimalEl) settingsAnimalEl.textContent = getAnimalDisplayName(my.animal);
        const inviteAnimalEl = document.getElementById('inviteAnimalLabel');
        if (inviteAnimalEl) inviteAnimalEl.textContent = getAnimalDisplayName(my.animal);
        const avatarModal = document.getElementById('avatarModal');
        if (avatarModal && !avatarModal.classList.contains('d-none')) {
            renderAnimalAvatarGrid();
        }
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindAvatarControls);
} else {
    bindAvatarControls();
}

window.wkModuleStatus = window.wkModuleStatus || {
    ioAvailable: typeof io === 'function',
    settingsLoaded: false,
    gameLoaded: false,
    failedScript: null,
};

function loadCoreGameScripts() {
    const status = window.wkModuleStatus;
    if (status.settingsLoaded && status.gameLoaded) {
        window.dispatchEvent(new Event('wk:scriptsReady'));
        return;
    }

    status.failedScript = null;

    if (!status.settingsLoaded) {
        const existingSettings = document.getElementById('wkScriptSettings');
        if (existingSettings) existingSettings.remove();
        const settings = document.createElement('script');
        settings.id = 'wkScriptSettings';
        settings.async = false;
        settings.src = 'js/settings.js';
        settings.onload = () => {
            status.settingsLoaded = true;
            window.dispatchEvent(new CustomEvent('wk:scriptLoaded', { detail: { name: 'settings' } }));
            if (status.gameLoaded) {
                window.dispatchEvent(new Event('wk:scriptsReady'));
            }
        };
        settings.onerror = () => {
            status.failedScript = 'js/settings.js';
            window.dispatchEvent(new CustomEvent('wk:scriptError', { detail: { name: 'settings' } }));
        };
        document.body.appendChild(settings);
    }

    if (!status.gameLoaded) {
        const existingGame = document.getElementById('wkScriptGame');
        if (existingGame) existingGame.remove();
        const game = document.createElement('script');
        game.id = 'wkScriptGame';
        game.async = false;
        game.src = 'js/game.js';
        game.onload = () => {
            status.gameLoaded = true;
            window.dispatchEvent(new CustomEvent('wk:scriptLoaded', { detail: { name: 'game' } }));
            if (status.settingsLoaded) {
                window.dispatchEvent(new Event('wk:scriptsReady'));
            }
        };
        game.onerror = () => {
            status.failedScript = 'js/game.js';
            window.dispatchEvent(new CustomEvent('wk:scriptError', { detail: { name: 'game' } }));
        };
        document.body.appendChild(game);
    }
}

window.wkReloadGameScripts = loadCoreGameScripts;
loadCoreGameScripts();
