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

## 6. Building on GitHub Actions (No PC / Local SDK Required)

Two Ubuntu GitHub Actions workflows are pre-configured in `.github/workflows/`:

- **`Android Debug APK` (`.github/workflows/android-build.yml`)**: Runs automatically on pushes to `main` (and via **Run workflow**). Installs Node 22, JDK 21, and Android SDK 35, syncs Capacitor, builds `app-debug.apk` using test AdMob IDs, and uploads the **`wenakesh-debug-apk`** artifact for direct download onto your phone.
- **`Android Release AAB (Google Play)` (`.github/workflows/android-release-aab.yml`)**: Run manually via **Actions → Android Release AAB (Google Play) → Run workflow** (with optional `version_code` / `version_name` inputs) or by pushing a `v*` tag. Produces **`wenakesh-play-release-aab`** (`app-release.aab`) and **`wenakesh-signed-release-apk`** (`app-release.apk`).

Required **GitHub Repository Secrets** (**Settings → Secrets and variables → Actions**) before running the Release AAB workflow:
- `ANDROID_KEYSTORE_BASE64`: Base64-encoded `.jks` release keystore file
- `ANDROID_KEYSTORE_PASSWORD`: Keystore password
- `ANDROID_KEY_ALIAS`: Key alias inside the keystore (e.g., `wenakesh`)
- `ANDROID_KEY_PASSWORD`: Key password
- `ADMOB_APP_ID`: Production AdMob App ID (`ca-app-pub-XXXXXXXXXXXXXXXX~YYYYYYYYYY`)
- `ADMOB_BANNER_AD_UNIT_ID`: Production AdMob Banner Ad Unit ID (`ca-app-pub-XXXXXXXXXXXXXXXX/ZZZZZZZZZZ`)

