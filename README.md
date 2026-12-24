# Pagedroid

**Android 17 in a browser tab.** A whole Android system, running inside a web page with WebAssembly. It is not a single app and not a stream from a server.

**Try it: <https://android-in-browser.vercel.app>** (downloads about 158 MB the first time)

| Home screen | Apps | Calculator |
|---|---|---|
| ![Android 17 home screen](docs/screenshots/android-17-home.jpg) | ![Android 17 app list](docs/screenshots/android-17-apps.jpg) | ![Android 17 calculator](docs/screenshots/android-17-calculator.jpg) |

The page resumes a phone that has already started, reads the rest of the system only when Android asks for it, and keeps the phone on your device. It needs iOS 27 or macOS 27 (Safari 27), or a current Chrome or Edge. On an iPhone, add it to the Home Screen for full screen.

## Status

An experiment, paused in December 2026 in a state that can be tried. On an iPhone 18 Pro:

- **Start:** about 18 s the first time, 1.5 s afterwards.
- **Apps:** 0.7 to 3.5 s to open, by Android's own count.
- **Stability:** after more than ten apps in a row, iOS may end the page. It comes back as it was last saved.
- **Internet:** only websites that let other pages read them, unless you set up a relay server.
- **Background:** iOS suspends the page, and Android with it. No messages arrive meanwhile.

More numbers are in [docs/measurements.md](docs/measurements.md).

## Run it on your computer

You need Node.js 22 or later, Git, and Chrome or Edge.

```
node run.mjs
```

This runs [wasmdroid](https://github.com/Aditya1404Sal/wasmdroid)'s Android 17, on which this project builds, and downloads about 1.3 GB the first time. Open <http://127.0.0.1:8497/?sound=0> and press Start. To build this project's own page, see [player/README.md](player/README.md).

## What is where

- [player/](player/README.md): the web page
- [kernel/](kernel/README.md): our patches to the Linux kernel and the ARM64 translator
- [ios/](ios/README.md): a small iPhone app that shows the page

## License

[MIT](LICENSE), except `kernel/`: its patches change Linux and unkernel and are under the [GPL, version 2](kernel/LICENSE), as [kernel/README.md](kernel/README.md) says for each. `player/patches/` changes unkernel's JavaScript, which is [MIT](player/patches/LICENSE), too.

The published page also contains a Linux kernel (GPL-2.0). Its source is unkernel's, at the commit named in `.github/workflows/kernel.yml`, with the patches in `kernel/`.

## Citing

> Pagedroid: Android 17 in a browser tab, with WebAssembly. xiaozhah, 2026. <https://github.com/xiaozhah/Pagedroid>

## Credits

The Linux kernel for WebAssembly is [unkernel](https://github.com/pithings/unkernel). The Android 17 image (LineageOS) comes from [wasmdroid](https://github.com/Aditya1404Sal/wasmdroid), under its own licenses. Android is a trademark of Google LLC; this project is not affiliated with Google.
