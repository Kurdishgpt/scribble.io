(function initWenaKeshAdMobBanner() {
    const cap = window.Capacitor;
    const plugins = cap && cap.Plugins ? cap.Plugins : {};
    const adMob = plugins.AdMob;
    const isAndroidNative = Boolean(
        cap
        && typeof cap.isNativePlatform === 'function'
        && cap.isNativePlatform()
        && typeof cap.getPlatform === 'function'
        && cap.getPlatform() === 'android'
        && adMob,
    );

    if (!isAndroidNative) {
        return;
    }

    const adConfigBridge = window.WenaKeshAdConfig;
    const isTesting = Boolean(
        adConfigBridge
        && typeof adConfigBridge.isTesting === 'function'
        && adConfigBridge.isTesting(),
    );
    const configuredUnitId = adConfigBridge && typeof adConfigBridge.getBannerAdUnitId === 'function'
        ? String(adConfigBridge.getBannerAdUnitId() || '').trim()
        : '';

    // Official Google AdMob Android public test banner ID (used exclusively in debug/dev testing)
    const OFFICIAL_TEST_BANNER_ID = 'ca-app-pub-3940256099942544/6300978111';
    const adUnitId = isTesting ? OFFICIAL_TEST_BANNER_ID : configuredUnitId;

    if (!adUnitId || adUnitId.indexOf('YOUR_') === 0 || !/^ca-app-pub-\d+\/\d+$/.test(adUnitId)) {
        return;
    }

    const MENU_SCREENS = ['landing', 'settings'];
    const ACTIVE_GAME_SCREENS = ['searchingScreen', 'gameZone', 'gameEnded'];

    let isDestroyed = false;
    let isInitialized = false;
    let isInitializing = false;
    let consentChecked = false;
    let consentInFlight = null;
    let canRequestAds = false;
    let nonPersonalizedOnly = false;
    let isBackgrounded = Boolean(document.hidden);

    let bannerCreated = false;
    let bannerLoaded = false;
    let bannerLoading = false;
    let bannerVisible = false;
    let failureCount = 0;
    let nextAllowedRequestAt = 0;
    let showTimer = null;

    let screenObserver = null;
    const listenerHandles = [];

    function withTimeout(promise, ms) {
        let timerId = null;
        const timeoutPromise = new Promise((_, reject) => {
            timerId = setTimeout(() => {
                reject(new Error('AdMob timeout'));
            }, ms);
        });
        return Promise.race([promise, timeoutPromise]).finally(() => {
            if (timerId !== null) {
                clearTimeout(timerId);
            }
        });
    }

    function isScreenVisible(id) {
        const el = document.getElementById(id);
        return Boolean(el && !el.classList.contains('d-none'));
    }

    function isGameplayOrMatchActive() {
        return ACTIVE_GAME_SCREENS.some((id) => isScreenVisible(id));
    }

    function isMenuOrLobbyVisible() {
        return MENU_SCREENS.some((id) => isScreenVisible(id));
    }

    function isStartupLoaderVisible() {
        return isScreenVisible('wkSplashLoader');
    }

    function shouldShowBanner() {
        return Boolean(
            isInitialized
            && !isDestroyed
            && !isBackgrounded
            && navigator.onLine !== false
            && canRequestAds
            && !isStartupLoaderVisible()
            && !isGameplayOrMatchActive()
            && isMenuOrLobbyVisible(),
        );
    }

    function clearLayoutOffset() {
        document.documentElement.style.setProperty('--wk-admob-banner-height', '0px');
        if (document.body) {
            document.body.classList.remove('wk-admob-visible');
        }
    }

    function applyLayoutOffset(heightDp) {
        const safeHeight = Math.max(0, Math.ceil(Number(heightDp) || 0));
        if (safeHeight > 0 && shouldShowBanner()) {
            document.documentElement.style.setProperty('--wk-admob-banner-height', `${safeHeight}px`);
            if (document.body) {
                document.body.classList.add('wk-admob-visible');
            }
            return;
        }
        clearLayoutOffset();
    }

    function hideBannerNow() {
        if (showTimer) {
            clearTimeout(showTimer);
            showTimer = null;
        }
        clearLayoutOffset();
        bannerVisible = false;
        if (bannerCreated) {
            adMob.hideBanner().catch(() => {});
        }
    }

    async function showOrResumeBanner() {
        if (!shouldShowBanner() || bannerVisible || bannerLoading) {
            return;
        }

        if (bannerCreated && bannerLoaded) {
            bannerVisible = true;
            try {
                await adMob.resumeBanner();
            } catch (err) {
                bannerVisible = false;
                clearLayoutOffset();
            }
            if (!shouldShowBanner()) {
                hideBannerNow();
            }
            return;
        }

        if (Date.now() < nextAllowedRequestAt) {
            return;
        }

        bannerLoading = true;
        bannerCreated = true;
        bannerVisible = true;

        try {
            await adMob.showBanner({
                adId: adUnitId,
                adSize: 'ADAPTIVE_BANNER',
                position: 'BOTTOM_CENTER',
                margin: 0,
                isTesting,
                npa: nonPersonalizedOnly,
            });
            if (!shouldShowBanner()) {
                hideBannerNow();
            }
        } catch (err) {
            bannerCreated = false;
            bannerLoaded = false;
            bannerLoading = false;
            bannerVisible = false;
            clearLayoutOffset();
            const delayMs = Math.min(300000, 30000 * (2 ** Math.min(failureCount, 3)));
            nextAllowedRequestAt = Date.now() + delayMs;
            failureCount += 1;
        }
    }

    function syncBannerState() {
        if (!shouldShowBanner()) {
            hideBannerNow();
            return;
        }

        if (bannerVisible || bannerLoading) {
            return;
        }

        if (showTimer) {
            clearTimeout(showTimer);
        }
        showTimer = setTimeout(() => {
            showTimer = null;
            showOrResumeBanner().catch(() => {});
        }, 80);
    }

    async function ensureConsent() {
        if (consentChecked) {
            return canRequestAds;
        }
        if (consentInFlight) {
            return consentInFlight;
        }

        consentInFlight = (async () => {
            if (navigator.onLine === false) {
                return false;
            }
            try {
                let info = await withTimeout(adMob.requestConsentInfo(), 8000);
                if (
                    info
                    && info.isConsentFormAvailable
                    && info.status === 'REQUIRED'
                    && !isGameplayOrMatchActive()
                ) {
                    info = await withTimeout(adMob.showConsentForm(), 15000);
                }
                consentChecked = true;
                canRequestAds = Boolean(!info || info.canRequestAds !== false);
                nonPersonalizedOnly = Boolean(
                    info && info.status !== 'OBTAINED' && info.status !== 'NOT_REQUIRED',
                );
                return canRequestAds;
            } catch (err) {
                if (isTesting && navigator.onLine !== false) {
                    consentChecked = true;
                    canRequestAds = true;
                    nonPersonalizedOnly = true;
                    return true;
                }
                canRequestAds = false;
                return false;
            } finally {
                consentInFlight = null;
            }
        })();

        return consentInFlight;
    }

    async function registerListeners() {
        if (typeof adMob.addListener !== 'function') {
            return;
        }

        const track = (promise) => {
            if (promise && typeof promise.then === 'function') {
                promise.then((handle) => {
                    if (isDestroyed && handle && typeof handle.remove === 'function') {
                        handle.remove().catch(() => {});
                    } else if (handle) {
                        listenerHandles.push(handle);
                    }
                }).catch(() => {});
            }
        };

        track(adMob.addListener('bannerAdSizeChanged', (size) => {
            if (!shouldShowBanner()) {
                hideBannerNow();
                return;
            }
            applyLayoutOffset(size && size.height ? size.height : 0);
        }));

        track(adMob.addListener('bannerAdLoaded', () => {
            bannerLoading = false;
            bannerLoaded = true;
            failureCount = 0;
            nextAllowedRequestAt = 0;
            if (!shouldShowBanner()) {
                hideBannerNow();
            } else {
                bannerVisible = true;
            }
        }));

        track(adMob.addListener('bannerAdFailedToLoad', () => {
            bannerCreated = false;
            bannerLoaded = false;
            bannerLoading = false;
            bannerVisible = false;
            clearLayoutOffset();
            const delayMs = Math.min(300000, 30000 * (2 ** Math.min(failureCount, 3)));
            nextAllowedRequestAt = Date.now() + delayMs;
            failureCount += 1;
        }));
    }

    function observeScreens() {
        if (typeof MutationObserver !== 'function') {
            return;
        }
        screenObserver = new MutationObserver(() => {
            syncBannerState();
        });
        [...MENU_SCREENS, ...ACTIVE_GAME_SCREENS].forEach((id) => {
            const el = document.getElementById(id);
            if (el) {
                screenObserver.observe(el, {
                    attributes: true,
                    attributeFilter: ['class'],
                });
            }
        });
    }

    async function initializeAdMobAsync() {
        if (isDestroyed || isInitialized || isInitializing) {
            return;
        }
        if (navigator.onLine === false) {
            return;
        }
        isInitializing = true;
        try {
            await withTimeout(adMob.initialize({
                initializeForTesting: isTesting,
            }), 8000);
            await registerListeners();
            isInitialized = true;
            await ensureConsent();
            syncBannerState();
        } catch (err) {
            isInitialized = false;
        } finally {
            isInitializing = false;
        }
    }

    function handleOnline() {
        if (!isInitialized) {
            initializeAdMobAsync().catch(() => {});
            return;
        }
        ensureConsent()
            .then(() => syncBannerState())
            .catch(() => {});
    }

    function handleOffline() {
        hideBannerNow();
    }

    function handleBackground() {
        isBackgrounded = true;
        hideBannerNow();
    }

    function handleForeground() {
        isBackgrounded = false;
        if (isInitialized && !consentChecked && navigator.onLine !== false) {
            ensureConsent()
                .then(() => syncBannerState())
                .catch(() => {});
            return;
        }
        syncBannerState();
    }

    function cleanup() {
        if (isDestroyed) {
            return;
        }
        isDestroyed = true;
        clearLayoutOffset();
        if (showTimer) {
            clearTimeout(showTimer);
            showTimer = null;
        }
        if (screenObserver) {
            screenObserver.disconnect();
            screenObserver = null;
        }
        listenerHandles.forEach((handle) => {
            if (handle && typeof handle.remove === 'function') {
                handle.remove().catch(() => {});
            }
        });
        listenerHandles.length = 0;
        if (bannerCreated) {
            bannerCreated = false;
            bannerLoaded = false;
            bannerVisible = false;
            adMob.removeBanner().catch(() => {});
        }
    }

    observeScreens();

    window.addEventListener('online', handleOnline, { passive: true });
    window.addEventListener('offline', handleOffline, { passive: true });
    window.addEventListener('wk:startupReady', syncBannerState, { passive: true });
    window.addEventListener('wk:appBackground', handleBackground, { passive: true });
    window.addEventListener('wk:appForeground', handleForeground, { passive: true });
    window.addEventListener('pagehide', cleanup, { once: true });
    window.addEventListener('beforeunload', cleanup, { once: true });

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            handleBackground();
        } else {
            handleForeground();
        }
    });

    const scheduleInit = () => {
        const start = () => initializeAdMobAsync().catch(() => {});
        if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(start, { timeout: 1200 });
        } else {
            setTimeout(start, 650);
        }
    };

    if (document.readyState === 'complete') {
        scheduleInit();
    } else {
        window.addEventListener('load', scheduleInit, { once: true });
    }
}());
