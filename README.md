<p align="center">
  <img src="assets/icon.png" width="96" alt="FloatTube icon" />
</p>

<h1 align="center">FloatTube</h1>

<p align="center">
  A frameless, always-on-top, resizable mini YouTube player for Windows.<br/>
  Watch while you work in VS Code, Excel or your browser, with no tabs, address bar or bulky borders.
</p>

---

## Features

| | |
|---|---|
| **100% frameless** | No native title bar or borders, just a slim 32 px toolbar you can drag. |
| **Always on top** | Pin or unpin with one click (`Ctrl+Shift+T`). The pin is re-applied after minimize and restore. |
| **Fully responsive** | Resize from any edge or corner. YouTube reflows to fill the window at every size. The optional **16:9 lock** keeps the video area exactly 16:9 with no black bars. |
| **Built-in ad blocker** | Ghostery's open-source engine with the EasyList and uBlock Origin lists. It blocks ad requests, hides ad slots and removes ads from YouTube's player data. Lists are cached and refresh every 3 days. Toggle it with *⋯ → Block ads*. |
| **Video fullscreen your way** | YouTube's fullscreen button (or `F`) fills **the player window** at its current size by default. Switch to *⋯ → Fullscreen button → Fills the entire screen* for whole-monitor fullscreen. `Esc` exits either mode. |
| **Full YouTube** | The official site: search, sign-in, playlists, captions, speed and recommendations. Sign-in persists between launches. Sign-in always uses your password: passkey / Windows Hello prompts are turned off. |
| **Opacity** | Slider, mouse wheel or `Ctrl+Alt+↑/↓`. **Opaque on hover** makes the window solid while the cursor is over it. |
| **Auto-hide toolbar** | Hides the toolbar until you move the cursor to the top edge. |
| **Global hotkey** | `Ctrl+Shift+Y` shows or hides the player from any app. |
| **Tray icon** | Left-click shows or hides the player. Right-click opens play/pause and all settings. |
| **Remembers placement** | Window size and position are restored, and the window is moved back on screen if its monitor is gone. |
| **Snap to corners** | Move the player to any screen corner in one click. |
| **Share helpers** | Copy the video link, copy it at the current time, or *Continue in browser* (pauses here and opens there at the same second). |
| **Open from clipboard** | Paste any YouTube link or 11-character video ID. |
| **Self-healing** | Shows an offline/error screen with *Try again* and recovers automatically if the page crashes. |
| **Installer + portable `.exe`** | Built with electron-builder and released automatically by GitHub Actions. |

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+Y` | Show / hide the player (works from any app) |
| `Ctrl+Shift+T` | Toggle always on top |
| `Ctrl+Alt+↑` / `Ctrl+Alt+↓` | Opacity up / down |
| `Alt+←` / `Alt+→`, mouse back/forward buttons | Back / forward |
| `Alt+Home` | YouTube home |
| `F5` / `Ctrl+R` | Reload (`Ctrl+F5` bypasses the cache) |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Zoom in / out / reset |
| Media keys | Play / pause / next (handled by YouTube) |

All of YouTube's own shortcuts (`K`, `J`, `L`, `F`, `M`, `C`, `Shift+N` …) work as usual. FloatTube only binds chords that YouTube doesn't use.

## Quick start

Requirements: **Node.js 22+** and **Git**.

```bash
git clone https://github.com/Amanthakeshan2000/floattube.git
cd floattube
npm install
npm start
```

### Build the Windows `.exe`

```bash
npm run build
```

Output in `dist/`:

- `FloatTube-Setup-1.0.0.exe`: standard installer (per-user; you can choose the folder)
- `FloatTube-Portable-1.0.0.exe`: runs without installing

### Scripts

| Script | Purpose |
|---|---|
| `npm start` | Run the app in development |
| `npm test` | Unit tests (URL and security policy) |
| `npm run smoke` | End-to-end test: boots the real app with a throwaway profile and checks security, opacity, pinning, navigation, popups, 16:9 lock, auto-hide, zoom and persistence |
| `npm run build` | Build the installer and portable `.exe` |
| `npm run build:dir` | Unpacked build only (fast, for checking the package) |
| `npm run icons` | Regenerate `assets/icon.ico` and `icon.png` (no dependencies needed) |

## Releasing

Push a version tag and GitHub Actions builds both `.exe` files and attaches them to a GitHub Release:

```bash
npm version patch          # bumps package.json and creates tag vX.Y.Z
git push --follow-tags
```

## Project structure

```text
floattube/
├── .github/workflows/release.yml   # CI: test → build → GitHub Release on v* tags
├── assets/                         # icon.ico (16–256 px) + icon.png
├── scripts/generate-icons.js       # dependency-free icon generator
├── src/
│   ├── main/                       # Electron main process
│   │   ├── main.js                 # lifecycle, single instance, tray, global hotkey
│   │   ├── player-window.js        # frameless window, YouTube guest, opacity,
│   │   │                           #   auto-hide toolbar, 16:9 lock, saved placement
│   │   ├── security.js             # session, permissions, popup/navigation guards
│   │   ├── url-policy.js           # what stays in-app vs. opens in the browser
│   │   ├── menus.js                # toolbar/tray menu + right-click menu
│   │   ├── actions.js              # copy link, continue in browser, clear data…
│   │   ├── keyboard.js             # in-app shortcuts
│   │   ├── ipc.js                  # validated renderer ↔ main channels
│   │   ├── store.js                # validated, atomic JSON settings
│   │   └── constants.js
│   ├── preload/preload.js          # minimal whitelisted bridge (contextBridge)
│   └── renderer/                   # toolbar UI (HTML/CSS/JS, strict CSP)
├── test/
│   ├── url-policy.test.js          # node:test unit tests
│   └── smoke/main.js               # end-to-end smoke test
└── package.json                    # scripts + electron-builder config
```

## Security model

- The toolbar UI runs **sandboxed** with `contextIsolation`, no Node.js and a strict Content-Security-Policy. It can only send a fixed list of commands, and the main process checks that each one comes from the UI's own top frame.
- YouTube runs in a **sandboxed `<webview>`** with its own persistent session (`persist:youtube`). Its preferences are locked in `will-attach-webview`, so it can never get Node.js or a preload script.
- **Navigation policy:** only `youtube.com`, `youtu.be` and Google sign-in domains load inside the player. Every other link opens in your default browser (only `http`/`https`), and YouTube's `/redirect?q=` wrappers are unwrapped first. No popup window is ever created.
- **Permissions** are deny-by-default. The page can only use fullscreen, clipboard write (for the share dialog), keyboard lock, encrypted media and the storage access needed for sign-in. Camera, microphone, location and notifications are blocked.
- **Google sign-in:** Google blocks sign-in from embedded Chromium browsers ("This browser or app may not be secure"). It detects them from the User-Agent and the Chromium Client Hints (`Sec-CH-UA` headers). FloatTube presents a consistent Firefox identity: a Firefox User-Agent whose version tracks the current release, with the Client Hint headers removed. A small preload removes the Chromium-only APIs (`navigator.userAgentData`, and `window.chrome` on Google pages) before any page script runs. It deletes them rather than faking values, so nothing about it can be detected as tampering. YouTube fully supports Firefox, and sign-in, playback and every feature work normally.
- **No passkeys:** the WebAuthn API is removed from the page, so Google never shows passkey or Windows Hello prompts and always asks for your password.
- **Ad blocking** runs on the YouTube session only. It uses `onBeforeRequest` and `onHeadersReceived`, which don't conflict with the header hook that sets the browser identity.

## Troubleshooting

- **Windows SmartScreen warns about the installer.** The builds are not code-signed. Click *More info → Run anyway*, or sign the builds with your own certificate (see the electron-builder docs).
- **Google sign-in says "This browser or app may not be secure".** Fixed in 1.1.0 and hardened in 1.2.0. Type your email normally; pasting it and pressing Enter instantly can look automated to Google. If you still see it, use *⋯ → Settings → Sign out and clear data…* to drop the old cookies and try again.
- **`Ctrl+Shift+Y` doesn't work.** Another app has already registered it. The tray icon still shows and hides the player.
- **The window is off-screen.** Right-click the tray icon and choose *Move to corner → Reset size and position*.
- **You want to start over.** Use *⋯ → Settings → Sign out and clear data…*, or delete `%APPDATA%\FloatTube`.

## Disclaimer

FloatTube is an independent open-source project. It is not affiliated with, endorsed by or sponsored by YouTube or Google. It loads the official YouTube website and does not modify, download or block its content.

## License

[MIT](LICENSE)
