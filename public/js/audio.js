/* global Howl, Howler */
(function initWenaKeshAudio() {
    const STORAGE_KEYS = {
        sound: 'wk_sound',
        music: 'wk_music',
        soundVol: 'wk_sound_vol',
        musicVol: 'wk_music_vol',
        muteAll: 'wk_mute_all',
    };

    const VALID_SCREENS = ['menu', 'search', 'lobby', 'game', 'results'];
    const MAX_CACHED_TRACKS = 2;
    const FADE_OUT_MS = 580;
    const FADE_IN_MS = 680;
    const RESUME_FADE_MS = 420;

    const MUSIC_CONFIG = {
        menu: {
            src: ['audio/music/bgm-menu.ogg', 'audio/music/bgm-menu.mp3'],
            baseVol: 0.72,
            loop: true,
        },
        search: {
            src: ['audio/music/bgm-search.ogg', 'audio/music/bgm-search.mp3'],
            baseVol: 0.66,
            loop: true,
        },
        lobby: {
            src: ['audio/music/bgm-lobby.ogg', 'audio/music/bgm-lobby.mp3'],
            baseVol: 0.68,
            loop: true,
        },
        game: {
            src: ['audio/music/bgm-game.ogg', 'audio/music/bgm-game.mp3'],
            baseVol: 0.56,
            loop: true,
        },
        results: {
            src: ['audio/music/bgm-results.ogg', 'audio/music/bgm-results.mp3'],
            baseVol: 0.74,
            loop: true,
        },
    };

    const SFX_CONFIG = {
        click: { src: ['audio/click.mp3'], baseVol: 0.62, throttleMs: 55, essential: true },
        categorySelect: { src: ['audio/category-select.mp3'], baseVol: 0.74, throttleMs: 45, essential: true },
        categoryUnselect: { src: ['audio/category-unselect.mp3'], baseVol: 0.64, throttleMs: 45, essential: true },
        roomJoin: { src: ['audio/room-join.mp3'], baseVol: 0.78, throttleMs: 280 },
        playerJoin: { src: ['audio/pop.mp3'], baseVol: 0.68, throttleMs: 160 },
        playerLeave: { src: ['audio/exit.mp3'], baseVol: 0.65, throttleMs: 160 },
        correct: { src: ['audio/correct.mp3'], baseVol: 0.88, throttleMs: 120 },
        correctOther: { src: ['audio/correct-other.mp3'], baseVol: 0.62, throttleMs: 120 },
        tick: { src: ['audio/tick.mp3'], baseVol: 0.62, throttleMs: 420 },
        clock: { src: ['audio/clock.mp3'], baseVol: 0.38, throttleMs: 1500 },
        timerStart: { src: ['audio/timer-start.mp3'], baseVol: 0.66, throttleMs: 240 },
        yourTurn: { src: ['audio/your-turn.mp3'], baseVol: 0.84, throttleMs: 280 },
        hint: { src: ['audio/hint.mp3'], baseVol: 0.62, throttleMs: 240 },
        gameStart: { src: ['audio/game-start.mp3'], baseVol: 0.86, throttleMs: 380 },
        gameOver: { src: ['audio/gameover.mp3'], baseVol: 0.78, throttleMs: 400 },
        win: { src: ['audio/win-fanfare.mp3'], baseVol: 0.90, throttleMs: 450 },
        chat: { src: ['audio/chat-msg.mp3'], baseVol: 0.42, throttleMs: 260 },
    };

    const GAMEPLAY_SFX_KEYS = [
        'roomJoin',
        'playerJoin',
        'playerLeave',
        'correct',
        'correctOther',
        'tick',
        'timerStart',
        'yourTurn',
        'hint',
        'gameStart',
        'gameOver',
        'win',
        'chat',
    ];

    function clampVol(val, fallback) {
        const num = Number(val);
        if (!Number.isFinite(num)) return fallback;
        return Math.max(0, Math.min(100, Math.round(num)));
    }

    function readStorage(key, fallback) {
        try {
            const v = localStorage.getItem(key);
            return v === null ? fallback : v;
        } catch (_) {
            return fallback;
        }
    }

    function writeStorage(key, value) {
        try {
            localStorage.setItem(key, String(value));
        } catch (_) {
            // Ignore private-mode storage quota errors
        }
    }

    // Persisted user preferences (defaults: Music ON at 45%, SFX ON at 80%, Mute All OFF)
    let soundEnabled = readStorage(STORAGE_KEYS.sound, '1') !== '0';
    let musicEnabled = readStorage(STORAGE_KEYS.music, '1') !== '0';
    let soundVolume = clampVol(readStorage(STORAGE_KEYS.soundVol, '80'), 80);
    let musicVolume = clampVol(readStorage(STORAGE_KEYS.musicVol, '45'), 45);
    let muteAll = readStorage(STORAGE_KEYS.muteAll, '0') === '1';

    // Runtime state
    let hasUserGesture = false;
    let tabHidden = Boolean(typeof document !== 'undefined' && document.hidden);
    let currentScreen = 'menu';
    let activeTrackKey = null;
    let activeSoundId = null;
    let transitionToken = 0;
    let duckFactor = 1;
    let duckTimer = null;
    let gameplayPreloaded = false;

    // Lazy-loaded caches & tracked timers (zero memory leaks)
    const musicCache = new Map(); // screenKey -> { howl, lastUsed }
    const musicFadeTimers = new Map(); // screenKey -> timeoutId
    const sfxCache = new Map(); // sfxKey -> Howl
    const sfxLastPlayed = new Map(); // sfxKey -> timestamp ms

    function tr(key, fallback) {
        if (window.wkI18n && typeof window.wkI18n.t === 'function') {
            const res = window.wkI18n.t(key);
            if (res && res !== key) return res;
        }
        return fallback;
    }

    function isHowlerAvailable() {
        return typeof Howl === 'function' && typeof Howler !== 'undefined';
    }

    function resumeAudioContext() {
        if (!isHowlerAvailable()) return;
        try {
            const ctx = Howler.ctx;
            if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
                const p = ctx.resume();
                if (p && typeof p.catch === 'function') p.catch(() => {});
            }
        } catch (_) {
            // Safe no-op on restricted mobile contexts
        }
    }

    function shouldPlayMusic() {
        return !muteAll && musicEnabled && musicVolume > 0 && !tabHidden && hasUserGesture;
    }

    function shouldPlaySfx() {
        return !muteAll && soundEnabled && soundVolume > 0 && !tabHidden;
    }

    function getTargetMusicVolume(screenKey) {
        const cfg = MUSIC_CONFIG[screenKey];
        if (!cfg || muteAll || !musicEnabled || tabHidden) return 0;
        const normalized = musicVolume / 100;
        // Gentle perceptual loudness curve so low slider values remain smooth & audible
        const curved = Math.pow(normalized, 1.35);
        return Math.max(0, Math.min(1, curved * cfg.baseVol * duckFactor));
    }

    function getTargetSfxVolume(sfxKey) {
        const cfg = SFX_CONFIG[sfxKey];
        if (!cfg || muteAll || !soundEnabled) return 0;
        const normalized = soundVolume / 100;
        const curved = Math.pow(normalized, 1.2);
        return Math.max(0, Math.min(1, curved * cfg.baseVol));
    }

    function clearTrackFadeTimer(key) {
        const t = musicFadeTimers.get(key);
        if (t) {
            clearTimeout(t);
            musicFadeTimers.delete(key);
        }
    }

    function pruneMusicCache() {
        if (musicCache.size <= MAX_CACHED_TRACKS) return;
        const candidates = [];
        musicCache.forEach((entry, key) => {
            if (key === activeTrackKey || key === currentScreen) return;
            if (entry.howl && entry.howl.playing()) return;
            candidates.push({ key, lastUsed: entry.lastUsed || 0 });
        });
        candidates.sort((a, b) => a.lastUsed - b.lastUsed);
        while (musicCache.size > MAX_CACHED_TRACKS && candidates.length > 0) {
            const drop = candidates.shift();
            clearTrackFadeTimer(drop.key);
            const entry = musicCache.get(drop.key);
            if (entry && entry.howl) {
                try {
                    entry.howl.stop();
                    entry.howl.unload();
                } catch (_) {
                    // Ignore unload error
                }
            }
            musicCache.delete(drop.key);
        }
    }

    function fadeOutTrack(key, durationMs = FADE_OUT_MS, { unloadAfter = false } = {}) {
        clearTrackFadeTimer(key);
        const entry = musicCache.get(key);
        if (!entry || !entry.howl) return;
        const howl = entry.howl;

        if (!howl.playing()) {
            try { howl.stop(); } catch (_) {}
            if (unloadAfter && key !== currentScreen) {
                try { howl.unload(); } catch (_) {}
                musicCache.delete(key);
            }
            return;
        }

        const currentVol = typeof howl.volume() === 'number' ? howl.volume() : 0;
        if (durationMs <= 0 || currentVol <= 0.002) {
            try { howl.stop(); } catch (_) {}
            if (unloadAfter && key !== currentScreen) {
                try { howl.unload(); } catch (_) {}
                musicCache.delete(key);
            } else {
                pruneMusicCache();
            }
            return;
        }

        try {
            howl.fade(currentVol, 0, durationMs);
        } catch (_) {
            howl.stop();
        }

        const timer = setTimeout(() => {
            musicFadeTimers.delete(key);
            // Guard: only stop if this track did not become active again during fade-out
            if (activeTrackKey === key && shouldPlayMusic()) return;
            try { howl.stop(); } catch (_) {}
            if (unloadAfter && key !== currentScreen) {
                try { howl.unload(); } catch (_) {}
                musicCache.delete(key);
            } else {
                pruneMusicCache();
            }
        }, durationMs + 45);
        musicFadeTimers.set(key, timer);
    }

    function stopAllMusic(fadeMs = 260) {
        transitionToken += 1;
        activeTrackKey = null;
        activeSoundId = null;
        musicCache.forEach((_, key) => {
            fadeOutTrack(key, fadeMs);
        });
    }

    function getOrCreateMusicHowl(screenKey) {
        if (!isHowlerAvailable()) return null;
        const cfg = MUSIC_CONFIG[screenKey];
        if (!cfg) return null;

        let entry = musicCache.get(screenKey);
        if (entry && entry.howl) {
            entry.lastUsed = Date.now();
            return entry.howl;
        }

        // Use Web Audio API (html5: false) for true gapless looping & smooth fades on iOS Safari
        const howl = new Howl({
            src: cfg.src,
            loop: Boolean(cfg.loop),
            volume: 0,
            preload: true,
            html5: false,
            onloaderror: () => {
                // Fail silently if offline/blocked so gameplay is never interrupted
            },
            onplayerror: () => {
                // Retry smoothly once unlocked on mobile browsers
                howl.once('unlock', () => {
                    if (currentScreen === screenKey && shouldPlayMusic()) {
                        applyActiveMusicVolume(RESUME_FADE_MS);
                    }
                });
            },
        });

        entry = { howl, lastUsed: Date.now() };
        musicCache.set(screenKey, entry);
        return howl;
    }

    function applyActiveMusicVolume(fadeMs = 140) {
        if (!activeTrackKey) return;
        const entry = musicCache.get(activeTrackKey);
        if (!entry || !entry.howl) return;
        const howl = entry.howl;
        const target = getTargetMusicVolume(activeTrackKey);

        if (!shouldPlayMusic() || target <= 0.0005) {
            fadeOutTrack(activeTrackKey, Math.min(fadeMs, 240));
            return;
        }

        clearTrackFadeTimer(activeTrackKey);
        const nowVol = typeof howl.volume() === 'number' ? howl.volume() : 0;
        if (fadeMs > 0) {
            try {
                if (activeSoundId !== null) {
                    howl.fade(nowVol, target, fadeMs, activeSoundId);
                } else {
                    howl.fade(nowVol, target, fadeMs);
                }
            } catch (_) {
                howl.volume(target);
            }
        } else {
            howl.volume(target);
        }
    }

    function startTrackForScreen(screenKey, { fadeInMs = FADE_IN_MS, fadeOutMs = FADE_OUT_MS } = {}) {
        if (!MUSIC_CONFIG[screenKey]) return;
        if (!shouldPlayMusic()) {
            stopAllMusic(220);
            return;
        }

        resumeAudioContext();

        // Already playing the exact requested screen track
        if (activeTrackKey === screenKey) {
            const existing = musicCache.get(screenKey);
            if (existing && existing.howl && existing.howl.playing()) {
                clearTrackFadeTimer(screenKey);
                existing.lastUsed = Date.now();
                applyActiveMusicVolume(Math.min(fadeInMs, 360));
                return;
            }
        }

        transitionToken += 1;
        const myToken = transitionToken;

        // Smoothly fade out EVERY other track so two tracks can never overlap
        musicCache.forEach((_, key) => {
            if (key !== screenKey) {
                fadeOutTrack(key, fadeOutMs);
            }
        });

        activeTrackKey = screenKey;
        activeSoundId = null;

        const howl = getOrCreateMusicHowl(screenKey);
        if (!howl) return;

        const beginPlayback = () => {
            if (myToken !== transitionToken) return;
            if (currentScreen !== screenKey || !shouldPlayMusic()) {
                try { howl.stop(); } catch (_) {}
                return;
            }

            // Double-ensure zero leftover overlapping tracks
            musicCache.forEach((other, key) => {
                if (key !== screenKey && other.howl && other.howl.playing() && !musicFadeTimers.has(key)) {
                    fadeOutTrack(key, 250);
                }
            });

            clearTrackFadeTimer(screenKey);
            const target = getTargetMusicVolume(screenKey);
            try {
                if (howl.playing()) {
                    howl.fade(howl.volume(), target, fadeInMs);
                } else {
                    howl.stop();
                    howl.volume(0);
                    const id = howl.play();
                    activeSoundId = id;
                    howl.fade(0, target, fadeInMs, id);
                }
            } catch (_) {
                // Autoplay restricted until gesture
            }
            pruneMusicCache();
        };

        if (howl.state() === 'loaded') {
            beginPlayback();
        } else {
            howl.off('load');
            howl.once('load', beginPlayback);
            if (howl.state() === 'unloaded') {
                howl.load();
            }
        }
    }

    function setScreen(screenName, options = {}) {
        const next = VALID_SCREENS.includes(screenName) ? screenName : 'menu';
        const changed = next !== currentScreen;
        currentScreen = next;

        if (!changed && activeTrackKey === next) {
            const entry = musicCache.get(next);
            if (entry && entry.howl && entry.howl.playing()) {
                return;
            }
        }

        // Stop any running countdown ticks when leaving the game screen
        if (next !== 'game') {
            stopSfx('clock');
            stopSfx('tick');
        }

        // Lazy-preload gameplay SFX once the player moves beyond the main menu
        if (next === 'search' || next === 'lobby' || next === 'game') {
            preloadGameplaySfx();
        }

        if (shouldPlayMusic()) {
            startTrackForScreen(next, options);
        } else if (activeTrackKey && activeTrackKey !== next) {
            stopAllMusic(200);
        }
    }

    function duckMusic(factor = 0.42, durationMs = 1100) {
        if (duckTimer) {
            clearTimeout(duckTimer);
            duckTimer = null;
        }
        duckFactor = Math.max(0.15, Math.min(1, factor));
        applyActiveMusicVolume(120);

        duckTimer = setTimeout(() => {
            duckTimer = null;
            duckFactor = 1;
            applyActiveMusicVolume(500);
        }, durationMs);
    }

    /* ── Sound Effects Engine ──────────────────────────────────────────── */
    function getOrCreateSfxHowl(name, { preload = true } = {}) {
        if (!isHowlerAvailable()) return null;
        const cfg = SFX_CONFIG[name];
        if (!cfg) return null;
        let howl = sfxCache.get(name);
        if (howl) return howl;

        howl = new Howl({
            src: cfg.src,
            preload,
            volume: getTargetSfxVolume(name),
            html5: false,
            onloaderror: () => {},
            onplayerror: () => {},
        });
        sfxCache.set(name, howl);
        return howl;
    }

    function preloadEssentialSfx() {
        Object.keys(SFX_CONFIG).forEach((key) => {
            if (SFX_CONFIG[key].essential) {
                getOrCreateSfxHowl(key, { preload: true });
            }
        });
    }

    function preloadGameplaySfx() {
        if (gameplayPreloaded) return;
        gameplayPreloaded = true;
        GAMEPLAY_SFX_KEYS.forEach((key) => {
            getOrCreateSfxHowl(key, { preload: true });
        });
    }

    function playSfx(name, { force = false, rate = 1 } = {}) {
        const cfg = SFX_CONFIG[name];
        if (!cfg) return;
        if (!shouldPlaySfx()) return;
        if (!hasUserGesture && !force) return;

        const now = Date.now();
        const last = sfxLastPlayed.get(name) || 0;
        if (!force && cfg.throttleMs && (now - last) < cfg.throttleMs) {
            return;
        }
        sfxLastPlayed.set(name, now);

        resumeAudioContext();
        const howl = getOrCreateSfxHowl(name, { preload: true });
        if (!howl) return;

        const vol = getTargetSfxVolume(name);
        if (vol <= 0.001) return;

        // Avoid clock or tick overlapping itself
        if (name === 'clock' && howl.playing()) return;

        try {
            howl.volume(vol);
            const id = howl.play();
            if (rate !== 1 && typeof id === 'number') {
                howl.rate(rate, id);
            }
        } catch (_) {
            // Safe no-op
        }

        // Gentle music ducking on celebratory / key cue moments
        if (name === 'win') duckMusic(0.36, 1550);
        else if (name === 'gameOver') duckMusic(0.42, 1200);
        else if (name === 'gameStart') duckMusic(0.55, 820);
        else if (name === 'yourTurn') duckMusic(0.68, 600);
    }

    function stopSfx(name) {
        const howl = sfxCache.get(name);
        if (!howl) return;
        try { howl.stop(); } catch (_) {}
    }

    /* ── UI Synchronization ────────────────────────────────────────────── */
    function updateSliderVisual(inputEl, pct) {
        if (!inputEl) return;
        const clamped = Math.max(0, Math.min(100, Math.round(pct)));
        inputEl.value = String(clamped);
        inputEl.style.setProperty('--wkaud-pct', `${clamped}%`);
    }

    function syncAudioUI() {
        const effectiveSoundOn = !muteAll && soundEnabled && soundVolume > 0;
        const effectiveMusicOn = !muteAll && musicEnabled && musicVolume > 0;

        // Top bar circular quick toggles on Main Menu
        const sBtn = document.getElementById('soundToggleBtn');
        if (sBtn) {
            sBtn.setAttribute('aria-pressed', String(effectiveSoundOn));
            sBtn.classList.toggle('is-muted', !effectiveSoundOn);
            const on = sBtn.querySelector('.icon-on');
            const off = sBtn.querySelector('.icon-off');
            if (on) on.classList.toggle('d-none', !effectiveSoundOn);
            if (off) off.classList.toggle('d-none', effectiveSoundOn);
        }

        const mBtn = document.getElementById('musicToggleBtn');
        if (mBtn) {
            mBtn.setAttribute('aria-pressed', String(effectiveMusicOn));
            mBtn.classList.toggle('is-muted', !effectiveMusicOn);
            const on = mBtn.querySelector('.icon-on');
            const off = mBtn.querySelector('.icon-off');
            if (on) on.classList.toggle('d-none', !effectiveMusicOn);
            if (off) off.classList.toggle('d-none', effectiveMusicOn);
        }

        // Subtle quick audio indicator buttons in Lobby / GameZone / Results headers
        ['lobbyAudioBtn', 'gameAudioBtn', 'resultsAudioBtn'].forEach((btnId) => {
            const btn = document.getElementById(btnId);
            if (!btn) return;
            const anyOn = effectiveSoundOn || effectiveMusicOn;
            btn.classList.toggle('is-muted', !anyOn);
            btn.setAttribute('aria-pressed', String(!anyOn));
            const on = btn.querySelector('.icon-on');
            const off = btn.querySelector('.icon-off');
            if (on) on.classList.toggle('d-none', !anyOn);
            if (off) off.classList.toggle('d-none', anyOn);
        });

        // Settings modal switches
        const sSwitch = document.getElementById('prefSoundSwitch');
        if (sSwitch) {
            sSwitch.setAttribute('aria-checked', String(soundEnabled && !muteAll));
            sSwitch.classList.toggle('is-on', soundEnabled && !muteAll);
        }

        const mSwitch = document.getElementById('prefMusicSwitch');
        if (mSwitch) {
            mSwitch.setAttribute('aria-checked', String(musicEnabled && !muteAll));
            mSwitch.classList.toggle('is-on', musicEnabled && !muteAll);
        }

        // Volume sliders & live readouts
        const mSlider = document.getElementById('prefMusicVolume');
        const sSlider = document.getElementById('prefSoundVolume');
        const mVal = document.getElementById('prefMusicVolText');
        const sVal = document.getElementById('prefSoundVolText');

        updateSliderVisual(mSlider, musicVolume);
        updateSliderVisual(sSlider, soundVolume);
        if (mVal) mVal.textContent = `${musicVolume}%`;
        if (sVal) sVal.textContent = `${soundVolume}%`;

        const mRow = document.getElementById('prefMusicCard');
        const sRow = document.getElementById('prefSoundCard');
        if (mRow) mRow.classList.toggle('is-off', !effectiveMusicOn);
        if (sRow) sRow.classList.toggle('is-off', !effectiveSoundOn);

        // Mute All button
        const muteBtn = document.getElementById('prefMuteAllBtn');
        const muteLabel = document.getElementById('prefMuteAllText');
        if (muteBtn) {
            muteBtn.classList.toggle('is-muted', muteAll);
            muteBtn.setAttribute('aria-pressed', String(muteAll));
            const iconMuted = muteBtn.querySelector('.wkaud-mute-on');
            const iconUnmuted = muteBtn.querySelector('.wkaud-mute-off');
            if (iconMuted) iconMuted.classList.toggle('d-none', !muteAll);
            if (iconUnmuted) iconUnmuted.classList.toggle('d-none', muteAll);
        }
        if (muteLabel) {
            const key = muteAll ? 'btn_unmute_all' : 'btn_mute_all';
            muteLabel.setAttribute('data-i18n', key);
            muteLabel.textContent = tr(key, muteAll ? 'Unmute All' : 'Mute All');
        }
    }

    /* ── Public Preference Setters ─────────────────────────────────────── */
    function markUserGesture() {
        if (!hasUserGesture) {
            hasUserGesture = true;
            resumeAudioContext();
            if (shouldPlayMusic() && !activeTrackKey) {
                startTrackForScreen(currentScreen, { fadeInMs: 900, fadeOutMs: 0 });
            }
        } else {
            resumeAudioContext();
        }
    }

    function setSound(enabled) {
        markUserGesture();
        soundEnabled = Boolean(enabled);
        if (soundEnabled && muteAll) {
            muteAll = false;
            writeStorage(STORAGE_KEYS.muteAll, '0');
            if (shouldPlayMusic()) startTrackForScreen(currentScreen, { fadeInMs: 420 });
        }
        if (soundEnabled && soundVolume === 0) {
            soundVolume = 60;
            writeStorage(STORAGE_KEYS.soundVol, soundVolume);
        }
        writeStorage(STORAGE_KEYS.sound, soundEnabled ? '1' : '0');
        if (!soundEnabled) {
            stopSfx('clock');
            stopSfx('tick');
        } else {
            playSfx('click', { force: true });
        }
        syncAudioUI();
    }

    function setMusic(enabled) {
        markUserGesture();
        musicEnabled = Boolean(enabled);
        if (musicEnabled && muteAll) {
            muteAll = false;
            writeStorage(STORAGE_KEYS.muteAll, '0');
        }
        if (musicEnabled && musicVolume === 0) {
            musicVolume = 45;
            writeStorage(STORAGE_KEYS.musicVol, musicVolume);
        }
        writeStorage(STORAGE_KEYS.music, musicEnabled ? '1' : '0');
        if (shouldPlayMusic()) {
            startTrackForScreen(currentScreen, { fadeInMs: 520 });
        } else {
            stopAllMusic(320);
        }
        syncAudioUI();
    }

    function setMusicVolume(percent) {
        markUserGesture();
        musicVolume = clampVol(percent, musicVolume);
        writeStorage(STORAGE_KEYS.musicVol, musicVolume);

        if (musicVolume > 0) {
            if (muteAll) {
                muteAll = false;
                writeStorage(STORAGE_KEYS.muteAll, '0');
            }
            if (!musicEnabled) {
                musicEnabled = true;
                writeStorage(STORAGE_KEYS.music, '1');
            }
            if (!activeTrackKey || !musicCache.get(activeTrackKey) || !musicCache.get(activeTrackKey).howl.playing()) {
                startTrackForScreen(currentScreen, { fadeInMs: 280 });
            } else {
                applyActiveMusicVolume(60);
            }
        } else {
            stopAllMusic(180);
        }
        syncAudioUI();
    }

    function setSoundVolume(percent) {
        markUserGesture();
        soundVolume = clampVol(percent, soundVolume);
        writeStorage(STORAGE_KEYS.soundVol, soundVolume);

        if (soundVolume > 0) {
            if (muteAll) {
                muteAll = false;
                writeStorage(STORAGE_KEYS.muteAll, '0');
                if (shouldPlayMusic()) startTrackForScreen(currentScreen, { fadeInMs: 360 });
            }
            if (!soundEnabled) {
                soundEnabled = true;
                writeStorage(STORAGE_KEYS.sound, '1');
            }
        } else {
            stopSfx('clock');
            stopSfx('tick');
        }
        syncAudioUI();
    }

    function setMuteAll(muted) {
        markUserGesture();
        muteAll = Boolean(muted);
        writeStorage(STORAGE_KEYS.muteAll, muteAll ? '1' : '0');
        if (muteAll) {
            stopSfx('clock');
            stopSfx('tick');
            stopAllMusic(220);
        } else {
            if (shouldPlayMusic()) {
                startTrackForScreen(currentScreen, { fadeInMs: 480 });
            }
            if (shouldPlaySfx()) {
                playSfx('click', { force: true });
            }
        }
        syncAudioUI();
    }

    function cleanup() {
        if (duckTimer) {
            clearTimeout(duckTimer);
            duckTimer = null;
        }
        musicFadeTimers.forEach((t) => clearTimeout(t));
        musicFadeTimers.clear();
        musicCache.forEach((entry) => {
            try {
                if (entry.howl) {
                    entry.howl.stop();
                    entry.howl.unload();
                }
            } catch (_) {}
        });
        musicCache.clear();
        sfxCache.forEach((howl) => {
            try { howl.stop(); } catch (_) {}
        });
        activeTrackKey = null;
        activeSoundId = null;
    }

    /* ── Tab Visibility & Mobile App-Switch Handling ───────────────────── */
    function handleHidden() {
        tabHidden = true;
        stopSfx('clock');
        stopSfx('tick');
        if (activeTrackKey) {
            const entry = musicCache.get(activeTrackKey);
            if (entry && entry.howl && entry.howl.playing()) {
                clearTrackFadeTimer(activeTrackKey);
                try {
                    entry.howl.pause();
                } catch (_) {}
            }
        }
    }

    function handleVisible() {
        if (!tabHidden) return;
        tabHidden = false;
        if (!hasUserGesture) return;
        resumeAudioContext();

        if (!shouldPlayMusic()) {
            stopAllMusic(0);
            return;
        }

        if (activeTrackKey === currentScreen) {
            const entry = musicCache.get(currentScreen);
            if (entry && entry.howl && entry.howl.state() === 'loaded') {
                clearTrackFadeTimer(currentScreen);
                const target = getTargetMusicVolume(currentScreen);
                try {
                    entry.howl.volume(0);
                    const id = activeSoundId !== null ? entry.howl.play(activeSoundId) : entry.howl.play();
                    activeSoundId = id;
                    entry.howl.fade(0, target, RESUME_FADE_MS, id);
                } catch (_) {
                    startTrackForScreen(currentScreen, { fadeInMs: RESUME_FADE_MS });
                }
                return;
            }
        }
        startTrackForScreen(currentScreen, { fadeInMs: RESUME_FADE_MS });
    }

    function resetDefaults() {
        soundEnabled = true;
        musicEnabled = true;
        soundVolume = 80;
        musicVolume = 45;
        muteAll = false;
        writeStorage(STORAGE_KEYS.sound, '1');
        writeStorage(STORAGE_KEYS.music, '1');
        writeStorage(STORAGE_KEYS.soundVol, '80');
        writeStorage(STORAGE_KEYS.musicVol, '45');
        writeStorage(STORAGE_KEYS.muteAll, '0');
        if (shouldPlayMusic()) {
            startTrackForScreen(currentScreen, { fadeInMs: 420 });
        } else {
            stopAllMusic(220);
        }
        syncAudioUI();
        playSfx('click', { force: true });
    }

    /* ── Public API ────────────────────────────────────────────────────── */
    window.wkAudio = {
        isSoundOn: () => soundEnabled && !muteAll && soundVolume > 0,
        isMusicOn: () => musicEnabled && !muteAll && musicVolume > 0,
        isMutedAll: () => muteAll,
        getSoundVolume: () => soundVolume,
        getMusicVolume: () => musicVolume,
        getScreen: () => currentScreen,
        getActiveTrack: () => activeTrackKey,
        toggleSound: () => setSound(!(soundEnabled && !muteAll)),
        toggleMusic: () => setMusic(!(musicEnabled && !muteAll)),
        toggleMuteAll: () => setMuteAll(!muteAll),
        setSound,
        setMusic,
        setSoundVolume,
        setMusicVolume,
        setMuteAll,
        setScreen,
        playSfx,
        stopSfx,
        duckMusic,
        preloadGameplaySfx,
        unlock: markUserGesture,
        syncUI: syncAudioUI,
        resetDefaults,
        cleanup,
    };

    /* ── Bind Controls & Browser Lifecycle ─────────────────────────────── */
    function bind() {
        // Ensure Howler global mute stays off so Music & SFX control volumes independently
        if (isHowlerAvailable()) {
            Howler.autoUnlock = true;
            Howler.autoSuspend = true;
            Howler.mute(false);
        }

        syncAudioUI();
        preloadEssentialSfx();

        const sBtn = document.getElementById('soundToggleBtn');
        if (sBtn) sBtn.addEventListener('click', () => window.wkAudio.toggleSound());

        const mBtn = document.getElementById('musicToggleBtn');
        if (mBtn) mBtn.addEventListener('click', () => window.wkAudio.toggleMusic());

        const sSwitch = document.getElementById('prefSoundSwitch');
        if (sSwitch) sSwitch.addEventListener('click', () => window.wkAudio.toggleSound());

        const mSwitch = document.getElementById('prefMusicSwitch');
        if (mSwitch) mSwitch.addEventListener('click', () => window.wkAudio.toggleMusic());

        const mSlider = document.getElementById('prefMusicVolume');
        if (mSlider) {
            mSlider.addEventListener('input', () => setMusicVolume(mSlider.value));
        }

        const sSlider = document.getElementById('prefSoundVolume');
        if (sSlider) {
            sSlider.addEventListener('input', () => setSoundVolume(sSlider.value));
            sSlider.addEventListener('change', () => {
                if (soundVolume > 0 && shouldPlaySfx()) {
                    playSfx('categorySelect', { force: true });
                }
            });
        }

        const muteBtn = document.getElementById('prefMuteAllBtn');
        if (muteBtn) {
            muteBtn.addEventListener('click', () => window.wkAudio.toggleMuteAll());
        }

        // First-gesture audio unlock (required by Chrome, Android & iOS Safari autoplay policies)
        const onFirstGesture = () => {
            markUserGesture();
            document.removeEventListener('pointerdown', onFirstGesture, true);
            document.removeEventListener('touchstart', onFirstGesture, true);
            document.removeEventListener('keydown', onFirstGesture, true);
        };
        document.addEventListener('pointerdown', onFirstGesture, { capture: true, passive: true });
        document.addEventListener('touchstart', onFirstGesture, { capture: true, passive: true });
        document.addEventListener('keydown', onFirstGesture, { capture: true, passive: true });

        // Re-sync if Howler loads asynchronously after bind()
        window.addEventListener('wk:howlerReady', () => {
            if (!isHowlerAvailable()) return;
            Howler.autoUnlock = true;
            Howler.autoSuspend = true;
            Howler.mute(false);
            preloadEssentialSfx();
            if (shouldPlayMusic() && !activeTrackKey) {
                startTrackForScreen(currentScreen, { fadeInMs: 650, fadeOutMs: 0 });
            }
        }, { once: true });

        // Re-sync localized labels (e.g. Mute All / Unmute All) on UI language switch
        window.addEventListener('wk:langChanged', syncAudioUI);

        // Pause / resume smoothly when switching tabs or minimizing on mobile
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) handleHidden();
            else handleVisible();
        });
        window.addEventListener('pagehide', handleHidden);
        window.addEventListener('pageshow', (evt) => {
            if (evt.persisted || !document.hidden) handleVisible();
        });
        window.addEventListener('wk:appBackground', handleHidden);
        window.addEventListener('wk:appForeground', handleVisible);
        window.addEventListener('beforeunload', cleanup);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }
}());
