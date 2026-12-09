# WenaKesh Android (Capacitor) Build & Signing Guide

The WenaKesh Android project is pre-configured with Capacitor 7 under `android/` (`com.wenakesh.game`, portrait orientation, phone & tablet support, native splash screen, WenaKesh launcher icons, hardware back-button support, and network reconnection).

> **Note:** Because WenaKesh uses a live Node.js + Socket.IO backend (`app.js` + `sockets.js`) for multiplayer rooms, `capacitor.config.json` points `server.url` to your deployed HTTPS WenaKesh server (currently `https://ais-pre-flxh7nfyh6ht5uehzg5ff5-1029075651927.europe-west2.run.app`) and falls back to `capacitor-www/offline.html` if launched offline. Update `server.url` in `capacitor.config.json` if you host the server on another domain, then run `npm run cap:sync`.

## Prerequisites (on your local machine or CI)
- Java JDK 17 or 21
- Android Studio / Android SDK (API 35, matching `android/variables.gradle`)
- Node.js 20+ and npm

## 1. Sync Capacitor Configuration
```bash
npm install
npm run cap:sync
```

## 2. Create a Release Signing Keystore (One-Time)
```bash
keytool -genkey -v -keystore android/wenakesh-release.jks -alias wenakesh -keyalg RSA -keysize 2048 -validity 10000
```
Copy `android/keystore.properties.example` to `android/keystore.properties` and set your passwords:
```properties
storeFile=wenakesh-release.jks
storePassword=YOUR_STORE_PASSWORD
keyAlias=wenakesh
keyPassword=YOUR_KEY_PASSWORD
```
(Keep `wenakesh-release.jks` and `keystore.properties` private and out of version control.)

## 3. Build a Signed Release APK
```bash
cd android
./gradlew assembleRelease
```
Output APK:
`android/app/build/outputs/apk/release/app-release.apk`

To install onto a connected Android phone via USB debugging:
```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

## 4. Build a Signed Android App Bundle (AAB) for Google Play Store
```bash
cd android
./gradlew bundleRelease
```
Output AAB:
`android/app/build/outputs/bundle/release/app-release.aab`

A 512×512 store listing icon is also prepared at `android/play-store-icon-512.png`.

## 5. Google AdMob Banner Configuration

WenaKesh integrates the Google Mobile Ads SDK (`@capacitor-community/admob`) to show a responsive adaptive banner at the bottom of the main menu and lobby screens while hiding ads during matchmaking, active rounds, drawing canvas gameplay, and final results.

- **Debug builds (`assembleDebug`)** automatically use Google's official Android test App ID (`ca-app-pub-3940256099942544~3347511713`) and test Banner Ad Unit ID (`ca-app-pub-3940256099942544/6300978111`) so real ads are never served during testing.
- **Release builds (`assembleRelease` / `bundleRelease`)** require your real AdMob IDs:

1. Sign in to [Google AdMob](https://apps.admob.com) and go to **Apps → Add app**.
2. Select **Android**, register **WenaKesh** (package name `com.wenakesh.game`), and copy your **App ID** (`ca-app-pub-XXXXXXXXXXXXXXXX~YYYYYYYYYY`).
3. Inside the app, go to **Ad units → Add ad unit → Banner**, name it (e.g. `WenaKesh Menu Banner`), and copy the **Ad unit ID** (`ca-app-pub-XXXXXXXXXXXXXXXX/ZZZZZZZZZZ`).
4. Copy `android/admob.properties.example` to `android/admob.properties` (excluded from Git) and fill in your IDs:
   ```properties
   ADMOB_APP_ID=ca-app-pub-XXXXXXXXXXXXXXXX~YYYYYYYYYY
   ADMOB_BANNER_AD_UNIT_ID=ca-app-pub-XXXXXXXXXXXXXXXX/ZZZZZZZZZZ
   ```
   *(Alternatively, set `ADMOB_APP_ID` and `ADMOB_BANNER_AD_UNIT_ID` as environment variables or Gradle `-P` properties in CI.)*
5. If you target users in the EEA/UK/Switzerland, configure your GDPR consent message under **Privacy & messaging** in AdMob so Google's UMP consent form (already wired in `admob-banner.js`) can prompt appropriately.
6. Run `npm run cap:sync` and then build your signed release APK (`./gradlew assembleRelease`) or Play Store AAB (`./gradlew bundleRelease`).

