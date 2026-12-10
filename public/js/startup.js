(function initWenaKeshStartup() {
    if (window.wkStartupInitialized) {
        return;
    }
    window.wkStartupInitialized = true;

    const loaderEl = document.getElementById('wkSplashLoader');
    const hostBridge = window.WenaKeshHost;
    const hasNativeLoadingOverlay = Boolean(
        hostBridge && typeof hostBridge.notifyAppReady === 'function',
    );
    if (!loaderEl) {
        window.wkStartupReady = true;
        if (hasNativeLoadingOverlay) {
            try {
                hostBridge.notifyAppReady();
            } catch (_) {
                // Ignore bridge error
            }
        }
        return;
    }

    const progressWrapEl = document.getElementById('wkLoaderProgressWrap');
    const dotsEl = document.getElementById('wkLoaderDots');
    const barFillEl = document.getElementById('wkLoaderBarFill');
    const percentEl = document.getElementById('wkLoaderPercent');
    const stageEl = document.getElementById('wkLoaderStage');
    const messageEl = document.getElementById('wkLoaderMessage');
    const errorBoxEl = document.getElementById('wkLoaderErrorBox');
    const errorTitleKuEl = document.getElementById('wkLoaderErrorTitleKu');
    const errorTitleEnEl = document.getElementById('wkLoaderErrorTitleEn');
    const errorDescEl = document.getElementById('wkLoaderErrorDesc');
    const retryBtnEl = document.getElementById('wkLoaderRetryBtn');

    const SORANI_MESSAGES = [
        'خەریکی ئامادەکردنی یارییەکەین...',
        'ئامادەی یارییە؟',
        'هاوڕێکانت چاوەڕێتن!',
        'با دەست بە یاری بکەین!',
        'فڵچە و ڕەنگەکان ئامادە دەکرێن...',
        'ژوورەکانی یاری دادەمەزرێن...',
    ];

    const HARD_TIMEOUT_MS = 8500;
    const MIN_VISIBLE_MS = 480;
    const START_AT = Date.now();

    let state = 'INITIALIZING'; // INITIALIZING | OFFLINE | ERROR | READY
    let currentProgress = 15;
    let messageIndex = Math.floor(Math.random() * SORANI_MESSAGES.length);
    let messageTimer = null;
    let watchdogTimer = null;
    let healthCheckTimer = null;
    let finishTimer = null;
    let cleanupDone = false;

    const handlers = {};

    function setProgress(pct, stageText) {
        if (state === 'READY') return;
        const clamped = Math.max(currentProgress, Math.min(100, Math.round(pct)));
        currentProgress = clamped;

        if (barFillEl) {
            barFillEl.style.transform = `scaleX(${clamped / 100})`;
        }
        if (percentEl) {
            percentEl.textContent = `${clamped}%`;
        }
        if (stageText && stageEl) {
            stageEl.textContent = stageText;
        }
    }

    function rotateMessage() {
        if (!messageEl || state !== 'INITIALIZING') return;
        messageEl.classList.add('is-swapping');
        setTimeout(() => {
            if (state !== 'INITIALIZING' || !messageEl) return;
            messageIndex = (messageIndex + 1) % SORANI_MESSAGES.length;
            messageEl.textContent = SORANI_MESSAGES[messageIndex];
            messageEl.classList.remove('is-swapping');
        }, 160);
    }

    function stopTimers() {
        if (messageTimer) {
            clearInterval(messageTimer);
            messageTimer = null;
        }
        if (watchdogTimer) {
            clearTimeout(watchdogTimer);
            watchdogTimer = null;
        }
        if (healthCheckTimer) {
            clearTimeout(healthCheckTimer);
            healthCheckTimer = null;
        }
        if (finishTimer) {
            clearTimeout(finishTimer);
            finishTimer = null;
        }
    }

    function teardownListeners() {
        if (cleanupDone) return;
        cleanupDone = true;
        window.removeEventListener('wk:scriptLoaded', handlers.onScriptLoaded);
        window.removeEventListener('wk:scriptsReady', handlers.onScriptsReady);
        window.removeEventListener('wk:scriptError', handlers.onScriptError);
        window.removeEventListener('online', handlers.onNetworkOnline);
        window.removeEventListener('offline', handlers.onNetworkOffline);
        window.removeEventListener('error', handlers.onStartupError);
        window.removeEventListener('unhandledrejection', handlers.onStartupRejection);
    }

    function finishStartup() {
        if (state === 'READY') return;
        state = 'READY';
        window.wkStartupReady = true;
        stopTimers();
        teardownListeners();

        setProgress(100, 'Ready to draw');

        const elapsed = Date.now() - START_AT;
        const waitMore = hasNativeLoadingOverlay ? 0 : Math.max(0, MIN_VISIBLE_MS - elapsed);

        finishTimer = setTimeout(() => {
            finishTimer = null;
            document.body.classList.remove('wk-startup-lock');
            window.dispatchEvent(new Event('wk:startupReady'));

            if (hasNativeLoadingOverlay) {
                loaderEl.classList.add('d-none');
                loaderEl.setAttribute('aria-hidden', 'true');
                try {
                    hostBridge.notifyAppReady();
                } catch (_) {
                    // Ignore bridge error
                }
                return;
            }

            loaderEl.classList.add('is-leaving');
            setTimeout(() => {
                loaderEl.classList.add('d-none');
                loaderEl.setAttribute('aria-hidden', 'true');
            }, 380);
        }, waitMore);
    }

    function showFailure(mode, kuTitle, enTitle, desc) {
        if (state === 'READY') return;
        state = mode;
        stopTimers();

        if (hasNativeLoadingOverlay) {
            loaderEl.classList.remove('d-none');
            loaderEl.removeAttribute('aria-hidden');
            try {
                if (typeof hostBridge.notifyAppError === 'function') {
                    hostBridge.notifyAppError();
                } else {
                    hostBridge.notifyAppReady();
                }
            } catch (_) {
                // Ignore bridge error
            }
        }

        if (progressWrapEl) progressWrapEl.classList.add('d-none');
        if (dotsEl) dotsEl.classList.add('d-none');
        if (errorBoxEl) errorBoxEl.classList.remove('d-none');
        if (errorTitleKuEl) errorTitleKuEl.textContent = kuTitle;
        if (errorTitleEnEl) errorTitleEnEl.textContent = enTitle;
        if (errorDescEl) errorDescEl.textContent = desc;
        if (retryBtnEl) retryBtnEl.disabled = false;
    }

    async function verifyServerHealth(timeoutMs) {
        if (typeof fetch !== 'function') {
            return Boolean(window.socket && window.socket.connected);
        }
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        try {
            const res = await fetch('/api/health', {
                method: 'GET',
                cache: 'no-store',
                signal: controller ? controller.signal : undefined,
            });
            return Boolean(res && res.ok);
        } catch (_) {
            return false;
        } finally {
            if (timer !== null) clearTimeout(timer);
        }
    }

    function evaluateCompletion() {
        if (state !== 'INITIALIZING') return;

        const mod = window.wkModuleStatus || {};
        const landingReady = Boolean(document.getElementById('landing'));
        const scriptsReady = Boolean(mod.settingsLoaded && mod.gameLoaded);
        const socketReady = Boolean(window.socket && window.socket.connected);

        if (landingReady && window.wkI18n && window.wkAudio) {
            setProgress(52, 'Loading game modules');
        }
        if (mod.settingsLoaded || mod.gameLoaded) {
            const nextStage = scriptsReady ? 'Connecting to lobby' : 'Loading room engine';
            setProgress(scriptsReady ? 78 : 65, nextStage);
        }

        if (scriptsReady && socketReady && landingReady) {
            setProgress(96, 'Connected');
            finishStartup();
            return;
        }

        if (scriptsReady && landingReady && !healthCheckTimer) {
            setProgress(88, 'Connecting to server');
            healthCheckTimer = setTimeout(async () => {
                healthCheckTimer = null;
                if (state !== 'INITIALIZING') return;
                if (navigator.onLine === false) {
                    showFailure(
                        'OFFLINE',
                        'پەیوەندی ئینتەرنێت نییە',
                        'No Internet Connection',
                        'Check your Wi-Fi or mobile data connection and tap Retry.',
                    );
                    return;
                }
                if (window.socket && window.socket.connected) {
                    finishStartup();
                    return;
                }
                const reachable = await verifyServerHealth(3200);
                if (state !== 'INITIALIZING') return;
                if (reachable) {
                    finishStartup();
                } else {
                    showFailure(
                        'ERROR',
                        'پەیوەندی بە سێرڤەرەوە نەکرا',
                        'Server Connection Failed',
                        'Unable to connect to WenaKesh right now. Please try again.',
                    );
                }
            }, 2200);
        }
    }

    function startWatchdog() {
        if (watchdogTimer) clearTimeout(watchdogTimer);
        watchdogTimer = setTimeout(() => {
            watchdogTimer = null;
            if (state !== 'INITIALIZING') return;

            const mod = window.wkModuleStatus || {};
            const landingReady = Boolean(document.getElementById('landing'));
            const isOnline = navigator.onLine !== false;
            if (mod.settingsLoaded && mod.gameLoaded && landingReady && isOnline) {
                finishStartup();
                return;
            }
            showFailure(
                navigator.onLine === false ? 'OFFLINE' : 'ERROR',
                'بارکردن زۆر خایاند',
                'Connection Timed Out',
                'WenaKesh took too long to initialize. Check your internet and tap Retry.',
            );
        }, HARD_TIMEOUT_MS);
    }

    function retryStartup() {
        if (state === 'READY') return;

        if (navigator.onLine === false) {
            showFailure(
                'OFFLINE',
                'پەیوەندی ئینتەرنێت نییە',
                'No Internet Connection',
                'Still offline. Turn on Wi-Fi or mobile data and tap Retry.',
            );
            return;
        }

        state = 'INITIALIZING';
        currentProgress = 25;
        if (errorBoxEl) errorBoxEl.classList.add('d-none');
        if (dotsEl) dotsEl.classList.remove('d-none');
        if (progressWrapEl) progressWrapEl.classList.remove('d-none');
        if (retryBtnEl) retryBtnEl.disabled = true;

        setProgress(35, 'Reconnecting to server');

        if (!messageTimer) {
            messageTimer = setInterval(rotateMessage, 2100);
        }
        startWatchdog();

        if (typeof io !== 'function') {
            window.location.reload();
            return;
        }

        if (typeof window.wkReloadGameScripts === 'function') {
            window.wkReloadGameScripts();
        }
        const sock = window.socket;
        if (sock && !sock.connected && typeof sock.connect === 'function') {
            try {
                sock.connect();
            } catch (_) {
                // Ignore reconnect exception
            }
        }
        evaluateCompletion();
    }

    handlers.onScriptLoaded = () => {
        if (state !== 'INITIALIZING') return;
        evaluateCompletion();
    };

    handlers.onScriptsReady = () => {
        if (state !== 'INITIALIZING') return;
        setProgress(82, 'Connecting to lobby');
        evaluateCompletion();
    };

    handlers.onScriptError = (evt) => {
        if (state === 'READY') return;
        const name = evt && evt.detail && evt.detail.name ? evt.detail.name : 'module';
        showFailure(
            navigator.onLine === false ? 'OFFLINE' : 'ERROR',
            'کێشە لە بارکردنی یاری هەیە',
            'Failed to Load Game Resources',
            `A required file (${name}) failed to load. Check your connection and tap Retry.`,
        );
    };

    handlers.onNetworkOffline = () => {
        if (state === 'READY') return;
        showFailure(
            'OFFLINE',
            'پەیوەندی ئینتەرنێت نییە',
            'No Internet Connection',
            'WenaKesh multiplayer needs an internet connection. Reconnect and tap Retry.',
        );
    };

    handlers.onNetworkOnline = () => {
        if (state === 'OFFLINE' || state === 'ERROR') {
            retryStartup();
        }
    };

    handlers.onStartupError = (evt) => {
        if (state !== 'INITIALIZING') return;
        const msg = evt && evt.message ? String(evt.message) : '';
        if (msg && msg.toLowerCase().indexOf('socket') !== -1) {
            showFailure(
                'ERROR',
                'کێشە لە دەستپێکردنی یاری هەیە',
                'Startup Error',
                'Could not initialize multiplayer session. Tap Retry to reload.',
            );
        }
    };

    handlers.onStartupRejection = () => {
        // Non-fatal async rejections during startup do not lock the splash
    };

    if (messageEl) {
        messageEl.textContent = SORANI_MESSAGES[messageIndex];
    }

    window.addEventListener('wk:scriptLoaded', handlers.onScriptLoaded);
    window.addEventListener('wk:scriptsReady', handlers.onScriptsReady);
    window.addEventListener('wk:scriptError', handlers.onScriptError);
    window.addEventListener('online', handlers.onNetworkOnline, { passive: true });
    window.addEventListener('offline', handlers.onNetworkOffline, { passive: true });
    window.addEventListener('error', handlers.onStartupError);
    window.addEventListener('unhandledrejection', handlers.onStartupRejection);

    if (retryBtnEl) {
        retryBtnEl.addEventListener('click', retryStartup);
    }

    if (window.socket && typeof window.socket.on === 'function') {
        window.socket.on('connect', () => {
            if (state === 'INITIALIZING') {
                evaluateCompletion();
            }
        });
    }

    window.addEventListener('pagehide', () => {
        stopTimers();
    }, { once: true });

    if (navigator.onLine === false) {
        handlers.onNetworkOffline();
        return;
    }

    setProgress(32, 'Initializing interface');
    messageTimer = setInterval(rotateMessage, 2100);
    startWatchdog();

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => evaluateCompletion(), { once: true });
    } else {
        evaluateCompletion();
    }
}());
