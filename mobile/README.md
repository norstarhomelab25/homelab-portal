# Phone apps

Small Android and iOS apps that show your portal full-screen with a bar at the bottom. The bar's **Launcher** button always takes you back to the launcher, from inside Nextcloud, Jellyfin, Immich or anything else.

- Your apps' pages stay inside the app: the portal's domain and its subdomains, like `cloud.example.com`. Links to other websites, email links and phone links open in the phone's own apps.
- **Press and hold Launcher** to reload the page or change the portal's address.
- Going back: Android's back gesture or button, or a swipe from the left edge on iOS.
- Downloads go to the Downloads folder on Android. On iOS they open the share sheet, where "Save to Files" keeps them.
- Sign-in works like a browser: the same codes, the same "trusted device" and the same session rules. The exception is passkeys: the apps' built-in web view can't reach the phone's passkeys, so in the apps you sign in with your password and code. Passkeys added in a browser keep working there. If the app sits in the background for longer than the portal's "all pages closed" setting, you sign in again.

The portal recognises the apps (they add `HomelabPortalApp` to their user agent). Inside them, apps open in the same view instead of a new tab, and sessions show up as "App on Android" or "App on iOS".

## Android

### Install

1. Get the `.apk`: from a build you ran (below), or one someone built for you.
2. Open it on the phone. Android asks to allow installs from that source (your browser or Files app). Allow it, then tap **Install**.
3. Open the app. If it was built without an address, it asks for one first: type the address you sign in at, like `example.com`.

### Build it

**On GitHub, nothing to install:** in your repository, open **Actions → Android app → Run workflow**. Fill in the name under the icon and your portal's address (or leave the address empty to ask on first launch). When the run finishes, download **android-app** from its Artifacts section and unzip it to get the `.apk`.

**On your computer**, with JDK 17+ and the Android SDK (Android Studio installs both):

```bash
cd mobile/android
./gradlew assembleRelease -PappName="My Portal" -PportalUrl=example.com
```

The app ends up in `app/build/outputs/apk/release/app-release.apk`.

### Updates install over the old app only if both are signed with the same key

Without a key of your own, each build gets a throwaway one, so to update you uninstall the old app first. Nothing is lost except the saved address and the sign-in. To keep one key, make it once and keep the file and passwords safe:

```bash
keytool -genkeypair -v -keystore portal.jks -alias portal -keyalg RSA -keysize 4096 -validity 10000
```

For builds on GitHub, add these repository secrets (Settings → Secrets and variables → Actions): `ANDROID_KEYSTORE_BASE64` (the output of `base64 -w0 portal.jks`), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`portal`) and `ANDROID_KEY_PASSWORD`. For builds on your computer, set `ANDROID_KEYSTORE_FILE` and the same three password variables.

## iOS

Apple doesn't let you install an app file straight onto an iPhone the way Android does. There are two ways in: build it on GitHub and install it from a Windows or Mac computer with Sideloadly, or build and install it with Xcode on a Mac. Either way it's signed with your Apple ID. With a free Apple ID that signature lasts 7 days, and then the app needs signing again.

### No Mac: build on GitHub, install with Sideloadly

1. In your repository, open **Actions → iOS app → Run workflow**. Fill in the name under the icon, your portal's address, and an app ID unique to you (like `com.yourname.portal`). When it finishes, download **ios-app** from the run's Artifacts and unzip it to get `HomelabPortal.ipa`.
2. On your computer, install [Sideloadly](https://sideloadly.io). On Windows it also needs iTunes from Apple's website, not the Microsoft Store version.
3. Connect the iPhone with a cable and tap **Trust** on the phone.
4. Drag the `.ipa` into Sideloadly, enter your Apple ID and press **Start**. Sideloadly asks for your Apple ID password so Apple will sign the app. Some people use a spare Apple ID for this.
5. On the phone, turn on **Settings → Privacy & Security → Developer Mode** (the phone restarts). Then go to **Settings → General → VPN & Device Management**, tap your Apple ID and choose **Trust**.

After 7 days the app stops opening until it's signed again: connect the phone and press Start in Sideloadly again. Sideloadly also has an automatic refresh option that does this for you while the computer is on.

### With a Mac: Xcode

1. Install Xcode (version 16 or newer) from the Mac App Store.
2. Open `mobile/ios/HomelabPortal.xcodeproj`.
3. Edit `Config/App.xcconfig`:
   - `APP_NAME`: the name under the icon.
   - `PORTAL_URL`: your address **without** `https://`, e.g. `example.com`, or leave it empty to ask on first launch.
   - `BUNDLE_ID`: something unique to you, like `com.yourname.portal`. Apple refuses one that someone else already used.
4. Click the project → **Signing & Capabilities** → **Team**, and add your Apple ID.
5. Connect your iPhone with a cable. On the phone, turn on **Settings → Privacy & Security → Developer Mode** (it restarts), then trust the computer.
6. Pick your iPhone at the top of Xcode and press **Run** (▶).
7. The first time, the phone asks you to trust the developer: **Settings → General → VPN & Device Management**, tap your Apple ID, then **Trust**.

With a free Apple ID the app stops opening after 7 days: plug the phone in and press Run again. With a paid Apple Developer account ($99 a year), either way of installing lasts a year, and Xcode can share the app with family through TestFlight.

### Why not "Add to Home Screen"?

Safari can put a website on the Home Screen as a web app, but iOS opens other subdomains (your apps) in a separate browser view that doesn't share the web app's sign-in, so you'd keep being asked to sign in. Kiosk-browser apps from the App Store (Kiosker and WebFrame are two) keep every page in one view and can work instead: set the start page to `https://example.com/launch`. Turn off **Open apps in a new tab** in the portal's account menu there, since those browsers don't do tabs.
