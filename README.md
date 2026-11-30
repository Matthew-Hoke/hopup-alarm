# HopUp Alarm

An iPhone alarm that won't let you sleep through it: a siren that keeps getting louder, your
name yelled at max volume, and (optionally) a camera check that only turns it off once it
sees you **standing up and doing 3 hops**.

Live at **https://matthew-hoke.github.io/hopup-alarm/**

## Phone locked all night (recommended)

iOS only lets its own Clock alarm (and App Store apps) ring while the phone is locked. A web
app can't. So the Clock alarm does the waking, and HopUp takes over once you stop it:

1. **Clock**: add an alarm at your wake-up time, Snooze off. Add 2 backup alarms 5 and 10 minutes later.
2. **Settings › Sounds & Haptics**: drag *Ringtone and Alert Volume* all the way up.
3. **Shortcuts › Automation › + › Alarm › Is Stopped**: pick those alarms, *Run Immediately*, then add 3 actions:
   - **Set Volume** to 100%
   - **Speak Text**: your wake-up line (HopUp's setup screen writes it for you, with a Copy button)
   - **Open URLs**: your personal HopUp link (also on the setup screen; it holds your name and settings)
4. Lock the phone and sleep. When you stop the alarm and unlock, HopUp opens in Safari. Tap once (iPhone requires a tap before a web page can make sound) and the siren starts.

If you open HopUp from a backup alarm after you've already passed the check, it stays quiet
and says you're already up. A **Ring anyway** button is there for practice runs.

## Or keep HopUp open all night

Tap **Arm alarm** and leave HopUp on screen, plugged in. It can then start ringing by itself
at the set time with no tap. This only works while it stays on screen.

## Turning it off

Choose on the setup screen:
- **Camera + 3 hops**: prop the phone up and stand back so it sees you head to toe. It takes a photo once it sees you standing, then counts 3 hops. The check uses Google's MediaPipe pose model, which runs on the phone, is cached for offline use, and falls back to a basic motion check if it can't load.
- **Hold a button**: hold for 3 seconds.

## Limits

- iOS caps loudness at the phone's volume. The Shortcut sets it to 100% when the alarm stops.
- A powered-off iPhone can't ring at all, not even the Clock alarm.
- You can still close Safari. The backup Clock alarms are what make it hard to go back to sleep.

## Files

`index.html`, `style.css`, `app.js` (screens, sound, camera, wake link), `hop.js` (standing
and hop detection), `sounds.js` (alarm sounds generated in code), `sw.js` (offline cache),
`test/hop.test.mjs` (run `node test/hop.test.mjs`).
