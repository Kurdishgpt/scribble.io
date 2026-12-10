package com.wenakesh.game;

import android.animation.Animator;
import android.animation.ObjectAnimator;
import android.animation.PropertyValuesHolder;
import android.animation.ValueAnimator;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.view.animation.DecelerateInterpolator;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import com.getcapacitor.WebViewListener;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final String PREFS_NAME = "WenaKeshHostPrefs";
    private static final String KEY_CUSTOM_SERVER_URL = "custom_server_url";
    private static final long LOAD_TIMEOUT_MS = 10000L;
    private static final long STARTUP_FALLBACK_DISMISS_MS = 4500L;
    private static final int BACKGROUND_BLUE = Color.parseColor("#0434A4");

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final List<Animator> loadingAnimators = new ArrayList<>();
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
        SplashScreen androidSplash = SplashScreen.installSplashScreen(this);
        androidSplash.setKeepOnScreenCondition(() -> false);
        androidSplash.setOnExitAnimationListener(splashScreenView -> splashScreenView.remove());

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
        cancelLoadingAnimators();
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

        DisplayMetrics dm = getResources().getDisplayMetrics();
        float density = dm.density > 0f ? dm.density : 1f;

        FrameLayout overlay = new FrameLayout(this);
        overlay.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        overlay.setBackgroundColor(BACKGROUND_BLUE);
        overlay.setClickable(true);
        overlay.setFocusable(true);

        ImageView bgImage = new ImageView(this);
        bgImage.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        bgImage.setScaleType(ImageView.ScaleType.CENTER_CROP);
        bgImage.setImageResource(R.drawable.splash_bg);
        overlay.addView(bgImage);

        LinearLayout centerColumn = new LinearLayout(this);
        centerColumn.setOrientation(LinearLayout.VERTICAL);
        centerColumn.setGravity(Gravity.CENTER_HORIZONTAL);
        FrameLayout.LayoutParams centerLp = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER
        );
        int sidePadPx = Math.round(24f * density);
        centerColumn.setPadding(sidePadPx, 0, sidePadPx, 0);
        centerColumn.setLayoutParams(centerLp);

        int maxLogoWidthPx = Math.round(440f * density);
        int widthByScreen = Math.round(dm.widthPixels * 0.86f);
        int widthByHeight = Math.round(dm.heightPixels * 0.44f * (1200f / 315f));
        int targetLogoWidth = Math.max(
            Math.round(200f * density),
            Math.min(maxLogoWidthPx, Math.min(widthByScreen, widthByHeight))
        );

        ImageView logoImage = new ImageView(this);
        LinearLayout.LayoutParams logoLp = new LinearLayout.LayoutParams(
            targetLogoWidth,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        logoLp.gravity = Gravity.CENTER_HORIZONTAL;
        logoImage.setLayoutParams(logoLp);
        logoImage.setAdjustViewBounds(true);
        logoImage.setScaleType(ImageView.ScaleType.FIT_CENTER);
        logoImage.setImageResource(R.drawable.splash_logo);
        logoImage.setContentDescription(getString(R.string.app_name));
        centerColumn.addView(logoImage);

        LinearLayout dotsRow = new LinearLayout(this);
        dotsRow.setOrientation(LinearLayout.HORIZONTAL);
        dotsRow.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams dotsRowLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        dotsRowLp.topMargin = Math.round(22f * density);
        dotsRowLp.gravity = Gravity.CENTER_HORIZONTAL;
        dotsRow.setLayoutParams(dotsRowLp);

        int dotSizePx = Math.round(8f * density);
        int dotGapPx = Math.round(5f * density);
        cancelLoadingAnimators();
        for (int i = 0; i < 3; i++) {
            View dot = new View(this);
            LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(dotSizePx, dotSizePx);
            dotLp.setMargins(dotGapPx, 0, dotGapPx, 0);
            dot.setLayoutParams(dotLp);

            GradientDrawable circle = new GradientDrawable();
            circle.setShape(GradientDrawable.OVAL);
            circle.setColor(Color.WHITE);
            dot.setBackground(circle);
            dot.setAlpha(0.38f);
            dot.setScaleX(0.75f);
            dot.setScaleY(0.75f);
            dotsRow.addView(dot);

            ObjectAnimator pulse = ObjectAnimator.ofPropertyValuesHolder(
                dot,
                PropertyValuesHolder.ofFloat(View.ALPHA, 0.35f, 1.0f),
                PropertyValuesHolder.ofFloat(View.SCALE_X, 0.72f, 1.08f),
                PropertyValuesHolder.ofFloat(View.SCALE_Y, 0.72f, 1.08f)
            );
            pulse.setDuration(520L);
            pulse.setStartDelay(i * 150L);
            pulse.setRepeatCount(ValueAnimator.INFINITE);
            pulse.setRepeatMode(ValueAnimator.REVERSE);
            pulse.setInterpolator(new DecelerateInterpolator());
            pulse.start();
            loadingAnimators.add(pulse);
        }
        centerColumn.addView(dotsRow);

        centerColumn.setAlpha(0f);
        centerColumn.setScaleX(0.96f);
        centerColumn.setScaleY(0.96f);
        centerColumn.animate()
            .alpha(1f)
            .scaleX(1f)
            .scaleY(1f)
            .setDuration(260L)
            .setInterpolator(new DecelerateInterpolator())
            .start();

        overlay.addView(centerColumn);
        contentRoot.addView(overlay);
        nativeLoadingOverlay = overlay;
    }

    private void cancelLoadingAnimators() {
        for (Animator anim : loadingAnimators) {
            if (anim != null) {
                anim.cancel();
            }
        }
        loadingAnimators.clear();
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
        cancelLoadingAnimators();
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
