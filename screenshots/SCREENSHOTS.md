# Surfer screenshots

Recreate the demo sites from a seeded local data directory, then capture the store images on a HiDPI laptop. Retakes use the same names, data, and window size so the PNGs match.

Shots:

| File | URL / state |
|---|---|
| `screenshots/files.png` | `/_admin#/site/default/images/` with `cover.png` selected |
| `screenshots/history.png` | `/_admin#/history` |
| `screenshots/settings.png` | `/_admin#/settings`, scrolled to the top |
| `screenshots/public.png` | `/images/` on the public site, with `cover.png` selected |

Leave out the login page, the password gate, Usage, empty history, the text editor, the add, edit, and remove dialogs, and the upload progress bar. Usage prints the browser origin and the placeholders `<username>` and `<app token>`.

## Capture

Follow the screenshot rules in `../../docs/docs/WRITING-GUIDE.md`. Admin shots include the Surfer sidebar and the top bar. They do not include the browser chrome or the Cloudron dashboard. The public shot is the visitor page: its own top bar, no admin sidebar.

The docs guide's 1100–1300 CSS width is for dashboard panels. These shots use a fullscreen 1440×900 CSS window, the same setup as the other app screenshot docs.

### Window

Use a separate Google Chrome window. The Cursor browser tab cannot be dragged out, and its page stays narrower than the monitor because of the side panel. `Browser.setWindowBounds` is denied on that target, and `window.resizeTo` does not change its `innerWidth`.

Launch Chrome as its own app window, with a fresh profile and a remote debugging port:

```bash
LANG=en_US.UTF-8 TZ=Europe/Berlin google-chrome \
  --remote-debugging-port=9232 \
  --user-data-dir=/tmp/surfer-chrome-profile \
  --no-first-run \
  --no-default-browser-check \
  --disable-extensions \
  --disable-translate \
  --ozone-platform=wayland \
  --start-maximized \
  --window-position=0,0 \
  --window-size=1440,900 \
  --lang=en-US \
  --app='http://localhost:3000/_admin#/site/default/images/'
```

That command opens on the 1920×1080 output at `devicePixelRatio` 1. Move that Chrome window onto the HiDPI panel. On this laptop the panel is 1440×900 CSS pixels (2880×1800 at 2×). Measure again after the move. Do not pass `--force-device-scale-factor`, and do not call `Emulation.setDeviceMetricsOverride`.

Log in once in this Chrome profile before the first capture. The app stores its session under `APP_DATA_DIR`, so restarts and retakes keep the login. If `data/screenshots` is removed, log in again. Do not print the session cookie.

Connect to `http://127.0.0.1:9232/json` and use the page target's debugger socket. Maximized still shows a title bar, so call `Browser.getWindowForTarget`, then `Browser.setWindowBounds` with `windowState: 'fullscreen'`.

Before every clip, evaluate in the page:

```js
JSON.stringify({ dpr: devicePixelRatio, innerWidth, innerHeight, screenW: screen.width, screenH: screen.height })
```

Proceed only when all of these are true:

- `devicePixelRatio === 2`, `screen.width === 1440`, and `screen.height === 900`. If `devicePixelRatio` is `1`, the Chrome window is still on the 1080p output. Move it and check again. A wider window on that output is not 2×.
- The window is fullscreen, so `innerWidth` is 1440 and `innerHeight` is 900.

Capture with `Page.captureScreenshot`, `fromSurface: true`, and `clip.scale: 1`. The PNG must be exactly 2× the CSS clip. Blur focus first (`document.activeElement.blur()`). Selection is stored on the file row, so blur keeps the preview. Use the light color scheme.

Clip targets:

| Shot | Clip |
|---|---|
| Files, history, settings | `.main` |
| Public | `.main-container` |

Do not call `Emulation.setDeviceMetricsOverride`. Do not set `clip.scale: 2` when `devicePixelRatio` is already 2. Do not upscale a 1× PNG. `browser_take_screenshot` is a layout check only; it is not the file that gets committed.

At that fullscreen 1440×900 CSS window and 2×, each clip is a 2880×1800 PNG. The `.main` and `.main-container` clips have no rounded corners, so no corner flood-fill is needed.

## Demo data

Use a dedicated local data directory. The seed wipes its target, so do not point it at `files/` or `db.sqlite`.

`data/screenshots` is local. Do not commit it.

```bash
export APP_DATA_DIR=$PWD/data/screenshots
```

Build the frontend, then start the app once and log in. Capture against this server, not the Vite dev server on port 5173.

```bash
npm run build
source .env.sh
APP_DATA_DIR=$PWD/data/screenshots \
CLOUDRON_APP_ORIGIN=http://localhost:3000 \
TZ=Europe/Berlin \
node ./server.js \
  data/screenshots/public \
  data/screenshots/db.sqlite \
  data/screenshots/favicon.png
```

Keep the OIDC issuer from `.env.sh`. `CLOUDRON_APP_ORIGIN` must stay `http://localhost:3000` so login matches the registered redirect. Do not set `CLOUDRON_APP_DOMAIN`. Default stays `localhost`, and View site points at this server. Do not click it.

The first start creates the settings table and the Default site row (`localhost` / `public`). Stop the server after login. The process holds the database open.

Then seed:

```bash
TZ=Europe/Berlin node screenshots/seed.js
```

The seed keeps `.session.store` and `.session.secret`, and wipes only the demo content. Start the app again with the same command.

The seed creates:

- Default, docs, and handbook.
- On Default: `index.html`, `style.css`, `404.html`, and `images/` with the four fixture files below. `images/` has no index file, so the public shot lists it.
- A few text files on docs and handbook, so those sites are not empty directories. The shots stay on Default.
- File mtimes exactly N days before the seed run, so the Modified column reads `2 days ago`, `5 days ago`, `last week`, and `2 weeks ago`. `prettyDate` uses `numeric: 'auto'`, so 8 days ago is `last week`.
- Six history rows. The Who column is stored on the row. It does not follow the logged-in account.
- Settings: folder listing on, title `Handbook`, index `index.html`, access restriction Public, no password.
- The favicon copied from `screenshots/fixtures/favicon.png`.

Seed and capture on the same day. History uses `toLocaleString()`, and the Modified column uses relative time, so a later day changes both. Use an `en-US` locale, the `Europe/Berlin` timezone, and the light color scheme.

The profile button shows the OIDC account that logged in. Surfer has no users table to rename. Log in as the account you want in that button.

## Sites

The sidebar lists sites in `publicDir` order: Default, docs, handbook. Default shows the name only. The other rows show the domain under the name.

| Site | Directory | Domain | Notes |
|---|---|---|---|
| Default | `public` | `localhost` | Files and public shots. Active in the sidebar. |
| docs | `public-docs` | `docs.example.com` | Sidebar only. |
| handbook | `public-handbook` | `handbook.example.com` | Sidebar only. |

## Files

`images/` is sorted by name. The committed fixtures are reused, not generated for each retake:

| File | Modified | Notes |
|---|---|---|
| `coast.jpg` | 8 days ago (`last week`) | `screenshots/fixtures/images/coast.jpg` |
| `cover.png` | 2 days ago | Selected. Preview shows the picture. `screenshots/fixtures/images/cover.png` |
| `diagram.png` | 14 days ago (`2 weeks ago`) | `screenshots/fixtures/images/diagram.png` |
| `mark.svg` | 5 days ago | `screenshots/fixtures/images/mark.svg` |

## History

The table sorts by When, newest first.

| When | Who | Site | Message |
|---|---|---|---|
| Today, 15:04 | Alex Chen (alex) | Default | Publish the handbook |
| Yesterday, 15:04 | Alex Chen (alex) | docs | API reference |
| 2 days ago, 15:04 | Alex Chen (alex) | handbook | Draft the style guide |
| 3 days ago, 15:04 | Alex Chen (alex) | Default | Build from commit abc |
| 5 days ago, 15:04 | Sam Okafor (sam) | docs | Fix the nav |
| 8 days ago, 15:04 | Alex Chen (alex) | Default | First upload |

The When column is `toLocaleString()` in `en-US` and `Europe/Berlin`, so the cell reads like `12/11/2026, 3:04:00 PM`. The day changes with the seed run. The clock stays 15:04.

## Take the shots

1. Confirm `devicePixelRatio` is 2 and the window fills the monitor at 1440×900 CSS. Fullscreen hides the title bar. Open `/_admin#/site/default/images/`. The sidebar shows Default, docs, and handbook, with Default active. The list is `coast.jpg`, `cover.png`, `diagram.png`, `mark.svg`. Click `cover.png`. The preview shows the picture, then Download, Copy link, and Open. No editor, dialog, or toast is open. Blur, then clip `.main`.
2. History: open `/_admin#/history`. Six rows, newest first, no empty state. Blur, then clip `.main`.
3. Settings: open `/_admin#/settings` and scroll to the top. Folder listing is on, the title is Handbook, the index is `index.html`, Public is selected, and the favicon is the fixture. Blur, then clip `.main`.
4. Public: open `http://localhost:3000/images/`. This page has its own top bar and a Log in button. Click `cover.png`. The preview shows the picture. Blur, then clip `.main-container`.

Write each PNG under `screenshots/`. Check the bitmap is 2× the CSS clip before keeping it.

`CloudronManifest.json` `mediaLinks` use these names on `https://screenshots.cloudron.io/io.cloudron.surfer/`: `files.png`, `history.png`, `settings.png`, `public.png`.
