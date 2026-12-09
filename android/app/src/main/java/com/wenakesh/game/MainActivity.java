package com.wenakesh.game;

import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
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

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
            webView.setHorizontalScrollBarEnabled(false);
            WebSettings settings = webView.getSettings();
            settings.setSupportZoom(false);
            settings.setBuiltInZoomControls(false);
            settings.setDisplayZoomControls(false);
            settings.setTextZoom(100);
            settings.setMediaPlaybackRequiresUserGesture(false);
            webView.addJavascriptInterface(new AdConfigBridge(), "WenaKeshAdConfig");
        }
    }
}
