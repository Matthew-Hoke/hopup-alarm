# HopUp Alarm

An iPhone alarm (installable web app) that only stops when the camera sees you
**standing up and doing 3 hops**.

- Starts loud and gets louder: 5 levels, from beeps to a full-scale two-tone siren.
- At max it **yells your name** (iPhone's built-in voice) and the screen strobes.
- No stop button. Pausing from the lock screen or Control Center doesn't work. Closing the app and reopening it brings the ringing straight back.
- To turn it off: tap **I'm up**, prop the phone up, and stand back so it sees you head to toe. It takes a photo once it sees you standing, then counts 3 hops. It keeps the standing photo and a mid-hop photo as proof.
- The hop check uses Google's MediaPipe pose model, which runs on the phone and is downloaded once, then cached for offline use. If it can't load, HopUp falls back to a basic motion check.

## Install on iPhone

1. Open the app's URL in **Safari**.
2. Tap **Share**, then **Add to Home Screen**.
3. Open HopUp from the home screen, type your name, and tap **Test it now** once.

## Every night

1. Turn the volume all the way up. iOS doesn't let any app (web or App Store) change your volume.
2. Plug in the charger and turn off Low Power Mode.
3. Tap **Arm alarm** and leave HopUp open on the dark alarm screen. iOS pauses web apps that aren't on screen, so don't lock the phone or switch apps. For safety, set *Settings › Display & Brightness › Auto-Lock › Never*.

## Limits (iOS web app)

- It must be on screen when the alarm time comes. A native App Store alarm could ring from the lock screen, but building one needs a Mac with Xcode.
- iOS caps loudness at your volume setting, and you can still turn the volume down with the side buttons.
- You can always force-quit the app. It rings again the next time you open it, for up to 3 hours.

## Files

`index.html`, `style.css`, `app.js` (screens, sound, camera), `hop.js` (standing and hop
detection), `sounds.js` (alarm sounds generated in code), `sw.js` (offline cache),
`test/hop.test.mjs` (run `node test/hop.test.mjs`).
