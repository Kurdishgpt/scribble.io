/* global socket, closeAllModals, openModal */
(function initWenaKeshMobileBridge() {
    const cap = window.Capacitor;
    const plugins = cap && cap.Plugins ? cap.Plugins : {};
    const isNative = Boolean(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());

    // Prevent accidental pinch-zoom gestures outside editable inputs on mobile WebViews
    document.addEventListener('gesturestart', (e) => {
        e.preventDefault();
    }, { passive: false });

    let lastBackTapAt = 0;

    function isVisible(id) {
        const el = document.getElementById(id);
        return Boolean(el && !el.classList.contains('d-none'));
    }

    function handleHardwareBack() {
        const modalIds = [
            'noGameFoundModal',
            'settingsModal',
            'tutorialModal',
            'aboutModal',
            'quitModal',
            'playModeModal',
        ];

        for (let i = 0; i < modalIds.length; i += 1) {
            const modalId = modalIds[i];
            if (isVisible(modalId)) {
                if (modalId === 'playModeModal' && isVisible('createRoomView')) {
                    const backBtn = document.getElementById('playModalBackBtn');
                    if (backBtn && !backBtn.classList.contains('d-none')) {
                        backBtn.click();
                        return;
                    }
                }
                if (typeof closeAllModals === 'function') {
                    closeAllModals({ keepSearch: modalId === 'settingsModal' });
                } else {
                    const el = document.getElementById(modalId);
                    if (el) el.classList.add('d-none');
                }
                return;
            }
        }

        if (isVisible('searchingScreen')) {
            const cancelBtn = document.getElementById('cancelSearchScreenBtn');
            if (cancelBtn) cancelBtn.click();
            return;
        }

        if (isVisible('gameEnded')) {
            const backHomeBtn = document.getElementById('backHomeBtn');
            if (backHomeBtn) backHomeBtn.click();
            return;
        }

        if (isVisible('settings')) {
            const leaveLobbyBtn = document.getElementById('leaveLobbyBtn');
            if (leaveLobbyBtn) leaveLobbyBtn.click();
            return;
        }

        if (isVisible('gameZone')) {
            const now = Date.now();
            if ((now - lastBackTapAt) < 1800) {
                lastBackTapAt = 0;
                if (typeof socket !== 'undefined' && socket) {
                    socket.emit('leaveRoom');
                }
                if (typeof window.showMainMenu === 'function') {
                    window.showMainMenu();
                }
            } else {
                lastBackTapAt = now;
                if (typeof window.showToast === 'function') {
                    const msg = typeof window.tr === 'function'
                        ? window.tr('back_leave_confirm')
                        : 'Press Back again to leave room';
                    window.showToast(msg, 'info');
                }
            }
            return;
        }

        // On main menu: open Quit modal or exit on quick double-back
        const now = Date.now();
        if ((now - lastBackTapAt) < 1800 && plugins.App && typeof plugins.App.exitApp === 'function') {
            plugins.App.exitApp();
            return;
        }
        lastBackTapAt = now;
        if (typeof openModal === 'function') {
            openModal('quitModal');
        }
    }

    function triggerFastReconnect() {
        if (typeof socket !== 'undefined' && socket && !socket.connected) {
            socket.connect();
        }
    }

    function handleConnectivityChange(connected) {
        const banner = document.getElementById('wkReconnectBanner');
        if (!connected) {
            if (banner && window.currentRoomID) {
                banner.classList.remove('d-none');
            }
            return;
        }
        triggerFastReconnect();
    }

    window.addEventListener('offline', () => handleConnectivityChange(false), { passive: true });
    window.addEventListener('online', () => handleConnectivityChange(true), { passive: true });

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && navigator.onLine !== false) {
            triggerFastReconnect();
        }
    });

    if (isNative) {
        if (plugins.App && typeof plugins.App.addListener === 'function') {
            plugins.App.addListener('backButton', handleHardwareBack);
            plugins.App.addListener('appStateChange', ({ isActive }) => {
                if (isActive) {
                    window.dispatchEvent(new Event('wk:appForeground'));
                    if (navigator.onLine !== false) {
                        triggerFastReconnect();
                    }
                } else {
                    window.dispatchEvent(new Event('wk:appBackground'));
                }
            });
        }

        if (plugins.Network && typeof plugins.Network.addListener === 'function') {
            plugins.Network.addListener('networkStatusChange', (status) => {
                handleConnectivityChange(Boolean(status && status.connected));
            });
        }

        const hideSplash = () => {
            if (plugins.SplashScreen && typeof plugins.SplashScreen.hide === 'function') {
                plugins.SplashScreen.hide({ fadeOutDuration: 240 }).catch(() => {});
            }
        };
        if (document.readyState !== 'loading') {
            hideSplash();
        } else {
            document.addEventListener('DOMContentLoaded', hideSplash, { once: true });
            window.addEventListener('load', hideSplash, { once: true });
            setTimeout(hideSplash, 1400);
        }
    }
}());
