# Keep Capacitor bridge, plugin annotations, and WebView JS interfaces
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.plugins.** { *; }
-keep class com.wenakesh.game.** { *; }

-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod

-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
    @android.webkit.JavascriptInterface <methods>;
}

-dontwarn org.apache.cordova.**
-dontwarn com.getcapacitor.**
