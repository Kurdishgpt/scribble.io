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
