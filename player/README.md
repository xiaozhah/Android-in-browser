# The player: Android 17 as a web page

A page that is a phone's screen. It resumes a phone that has already started, reads the system image only where Android reads it, and fills an iPhone's screen when it is opened from the Home Screen.

It runs on [unkernel](https://github.com/Aditya1404Sal/unkernel), Linux compiled to WebAssembly, with the Android 17 image of [wasmdroid](https://github.com/Aditya1404Sal/wasmdroid). It needs JSPI: Safari 27 (iOS 27, macOS 27) or a current Chrome or Edge.

## How a start works

1. `bake.html` starts Android from cold on a developer's computer and saves the machine and its disks. It does so twice:
   - `seed()` copies 28 of the system's files to the data disk and saves only that disk. The system image is compressed in clusters, so one page of it costs 256 KiB or more; a page of the data disk costs itself. It also stops Android from reading all of an app's code when it starts one.
   - `make()`, on a phone started from that disk, waits until Android is quiet, frees what a phone at rest does not need, moves idle memory to a swap disk, and rehearses a start (the clock jumps, the time zone changes, the app list opens), so that what a start reads is already in memory.
2. `pack.mjs` cuts these files into numbered pieces and compresses each with Brotli. The browser unpacks them itself (`Content-Encoding: br`).
3. `index.html` loads the machine's pieces, resumes it, and shows the home screen. The disks (data, swap and the 1 GB system image) are fetched where Android reads them, and stay in the browser's cache. A few seconds after the start the page also fetches what the usual apps read first, at low priority and at most 128 pieces of each disk.

`trace.json`, made with `record()` in the page's console, lists what a start and some use read, in order. `pack.mjs` lays the disks out in that order, so a read that has to wait brings the following pieces along.

## Your phone stays on your device

The first start downloads the machine (about 100 MB). From then on the phone lives in the browser's own storage:

- What Android writes to its disks goes to a file as it is written (`slots.ts`). A block that the last save has is never overwritten; its new version goes to another place.
- The whole machine is saved when the page goes to the background, and while nobody has touched it for eight seconds, at most once a minute (`saved.ts`). Android stands still for the moment that this takes.
- The next start reads that file, 0.7 to 1.1 GB, instead of downloading. Android goes on where it was: the same apps are open.

Android's own power menu works: opening it saves the machine, for the last minute may not be saved yet, and after "Power off" or "Restart" the page starts the phone as it was. A factory reset in Android's settings empties it (`main.ts`: Android looks for a recovery system, which this phone has not, and the page takes over from there). So does the switch in the iPhone app's own settings, at its next start.

A save that is cut off does no harm: the one before stays until the new one is complete. One page at a time owns the phone; a second one starts a phone that is not kept. The browser may delete a site's storage: Safari does so for sites that are not on the Home Screen and have not been used for seven days.

**When publishing:** a saved phone still reads what was never changed from `/phones/NAME/`, and needs the kernel it was saved with. `pack.mjs` puts the kernel beside the phone if `phones/NAME/unkernel.wasm` is there, so each phone has its own. Keep it all online, or its owner has to start anew; the page then says so and asks.

A reload goes through `again.html`, a page that is not cross-origin isolated. Safari then uses a new process; in the old one it keeps the previous page's 1 GB of memory, and the second or third reload fails.

## Files

| | |
|---|---|
| `src/main.ts`, `src/phone.ts` | the page: loading, screen, touch, keyboard, sound |
| `src/splash.ts` | the wait before the first picture, errors, the colour around the phone; English and Chinese |
| `src/pack.ts`, `src/devices.ts` | disks read over HTTP in chunks |
| `src/saved.ts`, `src/save-worker.ts`, `src/slots.ts` | the phone kept on this device |
| `src/direct.ts`, `src/direct-worker.ts`, `src/http.ts`, `src/tls.ts` | the internet through the browser's own connection |
| `src/local.ts` | the packed disks' chunks, kept on this device |
| `src/bake.ts` | the first start and the save |
| `site/` | what is served as it is, with `api/image.mjs`, which passes on parts of the system image from its GitHub release |
| `patches/` | our changes to unkernel's JavaScript: a resumed machine adopts the loaded memory instead of copying it, ten fingers, pausing a connection that Android reads slowly, cheaper interrupt polls in Safari, disks read straight into the machine's memory, and less asked of the browser's graphics process |
| `build.mjs`, `pack.mjs`, `serve.mjs` | build, pack and the development server; no packages needed |
| `tools/icon.py` | draws the icon of the page and of the iPhone app, and a wallpaper (Python, Pillow, numpy) |
| `../kernel/` | our kernel patches, built by `.github/workflows/kernel.yml` |

## Build and run

You need Node.js 24 and an unkernel checkout at the commit named in `.github/workflows/kernel.yml`, with `player/patches/*.patch` applied (`git apply`). The kernel is the workflow's `kernel` artifact; virgl and the system image come from wasmdroid (`node run.mjs` in the repository's root fetches them).

```
node player/build.mjs --unkernel UNKERNEL --kernel unkernel.wasm --virgl VIRGL --out site
node player/serve.mjs --site site --image android.erofs --map image.json --phones phones
```

Open `http://localhost:8742/player/src/bake.html?name=SEED` and, in the console, run `await seed()` once it says "home screen" (two minutes). Then open `bake.html?name=NAME&data=SEED` and run `await make()` (three minutes). Then:

```
node player/pack.mjs phones/NAME --map image.json --image android.erofs
```

and open `http://localhost:8742/?phone=NAME`.

## Internet

Without a server, Android uses the browser's own connection: the page answers its HTTP and HTTPS connections itself and asks the site with `fetch()`. For HTTPS, Android is made to trust an authority whose key is made on the device, cannot be read out and never leaves it. What this can and cannot do:

- A site must allow other pages to read it (CORS). The interfaces of GitHub, Wikipedia, OpenStreetMap and Open-Meteo do; google.com, F-Droid and most ordinary pages do not. For a page that cannot be read, a link offers to open it in the browser itself.
- No cookies, so no signing in on web pages, and no `User-Agent` of Android's own.
- Only HTTP and WebSocket on ports 80 and 443, and TLS 1.3. No UDP. A WebSocket is opened by the browser: the site sees
  the page's origin and may refuse it, and one that signs in by a header or a cookie is refused here. Programs that accept only their own certificate do not connect.
- Android's question whether there is internet is answered by the page.

For the rest, a page needs a server that speaks [Wisp](https://github.com/MercuryWorkshop/wisp-protocol), and none is set by default. `?wisp=wss://HOST/` sets one; the page asks first and remembers it. Whoever runs it sees which hosts the phone talks to. On a development server, `--wisp wasmdroid/src/local/wisp.mjs` uses this computer's connection at `ws://localhost:8742/wisp/`.

## Limits

- The first time an app is opened, its code still has to be downloaded; the screen can stand still for some seconds.
- An iPhone page can only fill the screen from the Home Screen (Share, Add to Home Screen).
- The microphone reaches Android, but very faintly. There is no camera app. Bluetooth and calls are not connected.
- iOS suspends a page in the background, and Android with it: no messages arrive meanwhile.
