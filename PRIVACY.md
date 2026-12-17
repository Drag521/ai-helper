# Phone privacy checklist (no root required)

Reduce carrier/manufacturer spyware and tracker exposure on a stock
Android phone. Everything here works without root or an unlocked
bootloader. Check items off as you go.

## 1. Find the snoopers

- [ ] Settings → Apps → see all apps. **Disable** (don't just close) anything
      you don't recognize: carrier services, "device care"/optimizer apps,
      preinstalled games/shopping, feedback/telemetry apps.
- [ ] Look specifically for: carrier IQ/analytics agents, manufacturer
      telemetry, ad-supported system apps. If it can't be disabled, restrict
      its permissions (below) and remove its network access where possible.
- [ ] Settings → Battery → Battery usage: anything you never opened eating
      background battery is a suspect. Disable it.

## 2. Permissions sweep

- [ ] Settings → Privacy → Permission manager. Review **Location, Microphone,
      Camera, Contacts, SMS, Phone, Nearby devices** app by app.
- [ ] Set location to **Only this time** or **Never** for anything that
      doesn't truly need it. Turn off "Allow background location" everywhere.
- [ ] Settings → Privacy → **Auto-revoke permissions** for unused apps: ON.
- [ ] Microphone/camera hardware toggles (quick settings) off when not in use;
      Android 12+ shows the green dot — learn what normal looks like.

## 3. Tracking & ads

- [ ] Settings → Privacy → Ads → **Delete advertising ID**.
- [ ] Install **DuckDuckGo** (free) and enable **App Tracking Protection** —
      it blocks trackers in *other* apps without root.
- [ ] Browser: Firefox + uBlock Origin, or DuckDuckGo browser. Ditch the
      stock browser if it's ad-driven.

## 4. Network privacy

- [ ] Settings → Network → **Private DNS** → `dns.quad9.net` (Quad9:
      privacy-respecting, blocks known malware domains).
- [ ] Home Wi-Fi: WPA3 (or WPA2-AES), **WPS off**, strong passphrase.
- [ ] **LAN Watchdog** (this project): scheduled `lan_scan` tasks flag new
      devices on your own network — env `AI_HELPER_LAN_NODE_ID=<your-node-id>`
      on the hub.

## 5. Accounts & sync hygiene

- [ ] Review which apps sync contacts/calendar/location to the cloud; turn
      off sync you don't use.
- [ ] Remove unused accounts (old carrier/OEM accounts especially).
- [ ] App updates: keep security-critical apps updating; turn *off*
      auto-update for junk preinstalled apps you haven't disabled yet.

## 6. Offline voice (no cloud ears)

- [ ] Use a FOSS offline TTS engine such as **Sherpa-ONNX TTS** as the
      system engine: Settings → Accessibility → Text-to-speech output →
      preferred engine. Our `announce` intent prefers it automatically when
      detected (`termux-tts-engines`).

_Last reviewed habit: re-run section 2 every few months — updates love
quietly re-enabling things._
