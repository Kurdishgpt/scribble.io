package com.wenakesh.game;

import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import com.getcapacitor.WebViewListener;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashSet;
import java.util.Set;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final String PREFS_NAME = "WenaKeshHostPrefs";
    private static final String KEY_CUSTOM_SERVER_URL = "custom_server_url";
    private static final long LOAD_TIMEOUT_MS = 10000L;
    private static final long STARTUP_FALLBACK_DISMISS_MS = 4500L;
    private static final int BACKGROUND_BLUE = Color.parseColor("#062888");

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Runnable timeoutRunnable;
    private Runnable startupFallbackRunnable;
    private View nativeLoadingOverlay;
    private boolean startupOverlayDismissed = false;
    private volatile String lastFailureReason = "";
    private long lastRendererRecoveryAt = 0L;

    private static final class AdConfigBridge {
        @JavascriptInterface
        public String getBannerAdUnitId() {
            return BuildConfig.ADMOB_BANNER_AD_UNIT_ID;
        }

        @JavascriptInterface
        public boolean isTesting() {
            return BuildConfig.ADMOB_IS_TESTING;
        }
    }

    private final class HostRecoveryBridge {
        @JavascriptInterface
        public void notifyAppReady() {
            runOnUiThread(() -> dismissNativeLoadingOverlay(true));
        }

        @JavascriptInterface
        public void notifyAppError() {
            runOnUiThread(() -> dismissNativeLoadingOverlay(false));
        }

        @JavascriptInterface
        public String getLastFailureReason() {
            return lastFailureReason != null ? lastFailureReason : "";
        }

        @JavascriptInterface
        public String getTargetServerUrl() {
            Bridge activeBridge = getBridge();
            if (activeBridge != null && !TextUtils.isEmpty(activeBridge.getServerUrl())) {
                return activeBridge.getServerUrl();
            }
            CapConfig defaults = CapConfig.loadDefault(MainActivity.this);
            return defaults.getServerUrl() != null ? defaults.getServerUrl() : "";
        }

        @JavascriptInterface
        public void retryServer() {
            runOnUiThread(() -> {
                Bridge activeBridge = getBridge();
                WebView webView = activeBridge != null ? activeBridge.getWebView() : null;
                if (webView == null) {
                    return;
                }
                if (!isLocalFallbackUrl(webView.getUrl())) {
                    return;
                }
                lastFailureReason = "";
                String targetUrl = getTargetServerUrl();
                if (!TextUtils.isEmpty(targetUrl)) {
                    webView.loadUrl(targetUrl);
                } else {
                    webView.reload();
                }
            });
        }

        @JavascriptInterface
        public boolean setServerUrl(String rawUrl) {
            final String normalized = normalizeHttpsUrl(rawUrl);
            if (normalized == null) {
                return false;
            }
            runOnUiThread(() -> {
                Bridge activeBridge = getBridge();
                WebView webView = activeBridge != null ? activeBridge.getWebView() : null;
                if (webView == null || !isLocalFallbackUrl(webView.getUrl())) {
                    return;
                }
                getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                    .edit()
                    .putString(KEY_CUSTOM_SERVER_URL, normalized)
                    .apply();
                lastFailureReason = "";
                webView.clearCache(true);
                recreate();
            });
            return true;
        }

        @JavascriptInterface
        public void resetServerUrl() {
            runOnUiThread(() -> {
                Bridge activeBridge = getBridge();
                WebView webView = activeBridge != null ? activeBridge.getWebView() : null;
                if (webView == null || !isLocalFallbackUrl(webView.getUrl())) {
                    return;
                }
                getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                    .edit()
                    .remove(KEY_CUSTOM_SERVER_URL)
                    .apply();
                lastFailureReason = "";
                webView.clearCache(true);
                recreate();
            });
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        applyCustomServerConfigIfSaved();
        super.onCreate(savedInstanceState);

        if (getWindow() != null && getWindow().getDecorView() != null) {
            getWindow().getDecorView().setBackgroundColor(BACKGROUND_BLUE);
        }

        if (savedInstanceState == null) {
            attachNativeLoadingOverlay();
        } else {
            startupOverlayDismissed = true;
        }

        Bridge activeBridge = getBridge();
        if (activeBridge == null) {
            return;
        }

        WebView webView = activeBridge.getWebView();
        if (webView != null) {
            webView.setBackgroundColor(BACKGROUND_BLUE);
            webView.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
            webView.setHorizontalScrollBarEnabled(false);
            webView.setVerticalScrollBarEnabled(false);

            WebSettings settings = webView.getSettings();
            settings.setSupportZoom(false);
            settings.setBuiltInZoomControls(false);
            settings.setDisplayZoomControls(false);
            settings.setTextZoom(100);
            settings.setMediaPlaybackRequiresUserGesture(false);
            disableWebViewForceDark(settings);

            webView.addJavascriptInterface(new AdConfigBridge(), "WenaKeshAdConfig");
            webView.addJavascriptInterface(new HostRecoveryBridge(), "WenaKeshHost");
        }

        activeBridge.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView view) {
                cancelTimeoutWatchdog();
                if (view == null) {
                    return;
                }
                final String startedUrl = view.getUrl();
                if (TextUtils.isEmpty(startedUrl)
                        || startedUrl.startsWith("about:blank")
                        || isLocalFallbackUrl(startedUrl)) {
                    return;
                }
                timeoutRunnable = () -> {
                    if (isFinishing() || isDestroyed()) {
                        return;
                    }
                    lastFailureReason = "timeout";
                    view.stopLoading();
                    loadOfflineFallback(view, "timeout");
                };
                mainHandler.postDelayed(timeoutRunnable, LOAD_TIMEOUT_MS);
            }

            @Override
            public void onReceivedError(WebView view) {
                lastFailureReason = "network_error";
                cancelTimeoutWatchdog();
            }

            @Override
            public void onReceivedHttpError(WebView view) {
                lastFailureReason = "http_error";
                cancelTimeoutWatchdog();
            }

            @Override
            public void onPageLoaded(WebView view) {
                cancelTimeoutWatchdog();
                if (view == null) {
                    return;
                }
                final String loadedUrl = view.getUrl();
                if (TextUtils.isEmpty(loadedUrl)) {
                    return;
                }
                if (isLocalFallbackUrl(loadedUrl)) {
                    dismissNativeLoadingOverlay(false);
                    return;
                }
                if (!loadedUrl.startsWith("https://")) {
                    return;
                }
                view.evaluateJavascript(
                    "(function(){return !!(document.getElementById('landing')||document.getElementById('gameZone')||document.getElementById('settings'));})()",
                    result -> {
                        if (!"true".equals(result) && !isFinishing() && !isDestroyed()) {
                            lastFailureReason = "server_unavailable";
                            loadOfflineFallback(view, "server_unavailable");
                        } else if ("true".equals(result)) {
                            scheduleStartupFallbackDismiss();
                        }
                    }
                );
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                cancelTimeoutWatchdog();
                long now = System.currentTimeMillis();
                if (now - lastRendererRecoveryAt > 5000L) {
                    lastRendererRecoveryAt = now;
                    recreate();
                    return true;
                }
                return false;
            }
        });
    }

    @Override
    public void onDestroy() {
        cancelTimeoutWatchdog();
        cancelStartupFallbackDismiss();
        nativeLoadingOverlay = null;
        mainHandler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    private void attachNativeLoadingOverlay() {
        if (startupOverlayDismissed || nativeLoadingOverlay != null) {
            return;
        }
        ViewGroup contentRoot = findViewById(android.R.id.content);
        if (contentRoot == null) {
            return;
        }

        FrameLayout overlay = new FrameLayout(this);
        overlay.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        overlay.setBackgroundColor(BACKGROUND_BLUE);
        overlay.setClickable(true);
        overlay.setFocusable(true);

        ImageView splashImage = new ImageView(this);
        splashImage.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        splashImage.setScaleType(ImageView.ScaleType.CENTER_CROP);
        splashImage.setImageResource(R.drawable.splash);
        overlay.addView(splashImage);

        contentRoot.addView(overlay);
        nativeLoadingOverlay = overlay;
    }

    private void scheduleStartupFallbackDismiss() {
        cancelStartupFallbackDismiss();
        if (startupOverlayDismissed || nativeLoadingOverlay == null) {
            return;
        }
        startupFallbackRunnable = () -> dismissNativeLoadingOverlay(true);
        mainHandler.postDelayed(startupFallbackRunnable, STARTUP_FALLBACK_DISMISS_MS);
    }

    private void cancelStartupFallbackDismiss() {
        if (startupFallbackRunnable != null) {
            mainHandler.removeCallbacks(startupFallbackRunnable);
            startupFallbackRunnable = null;
        }
    }

    private void dismissNativeLoadingOverlay(boolean animate) {
        cancelStartupFallbackDismiss();
        if (startupOverlayDismissed) {
            return;
        }
        startupOverlayDismissed = true;
        final View overlay = nativeLoadingOverlay;
        if (overlay == null) {
            return;
        }
        if (!animate || isFinishing() || isDestroyed()) {
            removeOverlayView(overlay);
            return;
        }
        overlay.animate()
            .alpha(0f)
            .setDuration(260L)
            .withEndAction(() -> removeOverlayView(overlay))
            .start();
    }

    private void removeOverlayView(View overlay) {
        if (overlay == null) {
            return;
        }
        overlay.setVisibility(View.GONE);
        ViewParent parent = overlay.getParent();
        if (parent instanceof ViewGroup) {
            ((ViewGroup) parent).removeView(overlay);
        }
        if (nativeLoadingOverlay == overlay) {
            nativeLoadingOverlay = null;
        }
    }

    @SuppressWarnings("deprecation")
    private static void disableWebViewForceDark(WebSettings settings) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            settings.setAlgorithmicDarkeningAllowed(false);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            settings.setForceDark(WebSettings.FORCE_DARK_OFF);
        }
    }

    private void cancelTimeoutWatchdog() {
        if (timeoutRunnable != null) {
            mainHandler.removeCallbacks(timeoutRunnable);
            timeoutRunnable = null;
        }
    }

    private String getOfflineUrl(String reason) {
        Bridge activeBridge = getBridge();
        if (activeBridge == null) {
            return null;
        }
        String baseErrorUrl = activeBridge.getErrorUrl();
        if (TextUtils.isEmpty(baseErrorUrl)) {
            baseErrorUrl = activeBridge.getScheme() + "://" + activeBridge.getHost() + "/offline.html";
        }
        if (TextUtils.isEmpty(reason)) {
            return baseErrorUrl;
        }
        return baseErrorUrl + "?reason=" + Uri.encode(reason);
    }

    private void loadOfflineFallback(WebView webView, String reason) {
        dismissNativeLoadingOverlay(false);
        String offlineUrl = getOfflineUrl(reason);
        if (webView != null && !TextUtils.isEmpty(offlineUrl)) {
            webView.loadUrl(offlineUrl);
        }
    }

    private boolean isLocalFallbackUrl(String url) {
        if (TextUtils.isEmpty(url)) {
            return false;
        }
        Bridge activeBridge = getBridge();
        String scheme = activeBridge != null ? activeBridge.getScheme() : "https";
        String host = activeBridge != null ? activeBridge.getHost() : "localhost";
        String localPrefix = scheme + "://" + host + "/";
        return url.startsWith(localPrefix) && url.contains("offline.html");
    }

    private void applyCustomServerConfigIfSaved() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String savedUrl = normalizeHttpsUrl(prefs.getString(KEY_CUSTOM_SERVER_URL, null));
        if (savedUrl == null) {
            return;
        }

        try {
            CapConfig defaultCfg = CapConfig.loadDefault(this);
            Uri parsed = Uri.parse(savedUrl);
            String host = parsed.getHost();
            if (TextUtils.isEmpty(host)) {
                return;
            }

            Set<String> allowList = new LinkedHashSet<>();
            String[] defaultAllow = defaultCfg.getAllowNavigation();
            if (defaultAllow != null) {
                for (String entry : defaultAllow) {
                    if (!TextUtils.isEmpty(entry)) {
                        allowList.add(entry);
                    }
                }
            }
            allowList.add(host);

            CapConfig.Builder builder = new CapConfig.Builder(this)
                .setServerUrl(savedUrl)
                .setErrorPath(defaultCfg.getErrorPath())
                .setHostname(defaultCfg.getHostname())
                .setAndroidScheme(defaultCfg.getAndroidScheme())
                .setAllowNavigation(allowList.toArray(new String[0]))
                .setBackgroundColor(defaultCfg.getBackgroundColor())
                .setCaptureInput(defaultCfg.isInputCaptured())
                .setAllowMixedContent(defaultCfg.isMixedContentAllowed());

            JSONObject pluginsObj = readPluginsConfigFromAssets();
            if (pluginsObj != null) {
                builder.setPluginsConfiguration(pluginsObj);
            }

            this.config = builder.create();
        } catch (Exception ignored) {
            // Fall back to default capacitor.config.json
            this.config = null;
        }
    }

    private JSONObject readPluginsConfigFromAssets() {
        try (InputStream is = getAssets().open("capacitor.config.json");
             ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[4096];
            int read;
            while ((read = is.read(chunk)) != -1) {
                buffer.write(chunk, 0, read);
            }
            String json = new String(buffer.toByteArray(), StandardCharsets.UTF_8);
            JSONObject root = new JSONObject(json);
            return root.optJSONObject("plugins");
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String normalizeHttpsUrl(String rawUrl) {
        if (rawUrl == null) {
            return null;
        }
        String trimmed = rawUrl.trim();
        if (trimmed.isEmpty()) {
            return null;
        }
        while (trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        Uri uri = Uri.parse(trimmed);
        String scheme = uri.getScheme();
        String host = uri.getHost();
        if (!"https".equalsIgnoreCase(scheme) || TextUtils.isEmpty(host)) {
            return null;
        }
        return trimmed;
    }
}
