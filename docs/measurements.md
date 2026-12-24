# Measurements

## Where the time goes

Measured on 2026-12-23 on a MacBook with an M2 Pro (10 cores) and 16 GB of memory, in a Chromium-based browser. The same kind of work in Android 17's terminal and directly on the host:

| Work | Android in the browser | Host | Reading |
|---|---|---|---|
| 300,000 small system calls (`dd`, 64-byte blocks) | 0.14 s | 0.24 s | The kernel is compiled, and is on par. The operating systems differ, so this does not show it is faster than the host. |
| MD5 of 100 MB | 0.46 s | 0.17 to 0.18 s | A simple hot loop is about 2.6 times slower after translation. |
| 200,000 iterations of a shell loop | 15.5 s | 0.14 to 0.80 s | About 20 to 110 times slower. The shells differ, so only the order of magnitude counts. |

During a cold boot the page used up to about 4.7 CPU cores. The evidence points to translated user programs as the main bottleneck, mostly code that jumps a lot and runs each piece only a few times. Graphics already use the GPU through WebGL2; their limit was not measured.

**The slow shell loop** (`i=$((i+1))`), explained on 2026-12-24: it is not a fault. An iteration is several thousand ARM instructions, spread over many small pieces of code, and the translator runs such code at roughly 150 million instructions a second. Code with tight loops fares much better. On an M2 Pro, Android in Safari of the iOS simulator against the Mac's own tools:

| | Android | macOS | |
|---|---|---|---|
| MD5 of 100 MB | 0.5 to 0.8 s | 0.2 s | 2 to 4 times |
| SHA-256 of 100 MB | 0.5 to 0.6 s | 0.4 s | under 2 times |
| Shell loop, 300,000 iterations | 27.9 s | 1.1 s | about 26 times |

The programs differ (toybox and mksh against Apple's), and another Android was starting on the same Mac, so read these as orders of magnitude. In the first seconds after a resume, the garbage collector of Android's runtime took over a quarter of the time spent in Android's programs.

# The player

Measured on 2026-12-24 on the same Mac: in the built-in browser, and in Safari of the iOS 27.3 simulator (iPhone 17 Pro). A simulator uses the Mac's processor and graphics; numbers from a real iPhone are [at the end](#on-an-iphone-18-pro-2026-12-24). The first use of a drawing effect took up to 3 seconds in the simulator, with almost nothing being downloaded; we suspect shader compilation.

| | |
|---|---|
| Starts in a row in Safari with `kernel/stopper.patch` | 60 of 60 (before: about 1 in 4 hung) |
| Memory of the page in Safari, home screen | up to 1.05 GB |
| Memory of the page in Safari, after opening Settings | up to 1.56 GB |
| Compressed download before the first picture | about 97 MB for the machine, and about 15 MB of its disks |

Opening apps for the first time after a start, as Android reports it. "150 ms" is a local server that answers every request 150 ms late, over HTTP/1.1 with at most six requests at a time:

| | Settings | Clock |
|---|---|---|
| Mac, no delay | 2.5 s | 1.5 s |
| iOS simulator, no delay | 2.9 s | 2.2 s |
| iOS simulator, 150 ms | 5.3 s | 5.3 s |
| iOS simulator, 150 ms, opened again | 1.9 s | 1.6 s |

What helped, on the Mac with 150 ms, one second after the start:

| | Settings | Clock |
|---|---|---|
| Pieces fetched one by one | 25.7 s | 16.8 s |
| A missed piece brings the next six | 12.1 s | 9.1 s |
| 28 system files moved to the data disk | 8.4 s | 7.6 s |

These are single runs. The files were moved because the system image is compressed in clusters of 256 KiB or more: a session with ten apps read 204 MB of it. Afterwards it read 69 MB of the image and 149 MB of the data disk, which compresses to about a third.

## Kept on the device

Measured on 2026-12-24 in the iOS 27.3 simulator, from a local server:

| | |
|---|---|
| Start from the published phone, to the first picture | 3.3 to 3.7 s |
| Start from the phone saved on the device | 2.3 to 2.7 s, without downloading the machine |
| A save | 1.3 to 1.8 s in all; Android stands still for at most 0.2 to 0.5 s while it is written |
| Size of a save | 0.7 to 1.05 GB, twice that while the next one is written |
| After the iPhone app of that time was killed, four times, twice of them during a save | the phone was there, with a consistent state |
| Saved after going to the background | 1.3 s |

Installing an app of 7 MB from a file took 6 seconds.

## Scrolling the Settings list

On the development Mac (Chromium), 1206 × 2436, after the machine is warm; 345 frames of six drags, from `dumpsys gfxinfo framestats`:

| | median | 90 % | 99 % |
|---|---|---|---|
| From one finished frame to the next | 16.9 ms | 19.8 ms | 30.3 ms |
| Of a frame, issuing the draw commands | 14.4 ms | 17.3 ms | 27.5 ms |

Everything else in a frame is small. A device that is slower than this Mac will miss the 16.7 ms of a 60 Hz frame there first. Not yet measured on an iPhone.

The app thread that draws (RenderThread) computes for 13.8 ms of processor time a frame and waits for almost nothing: the time is translated code of the graphics library and driver, not the GPU.

### Less memory (2026-12-24, 1206x2436, 60 Hz)

The phone with 832 MB and `kernel/ondemand.patch`, beside the one with 1 GB before it. Nine apps in turn, in Chrome on the same Mac, then a scripted 22 openings in the simulator, a web browser among them:

| | 1 GB, before | 832 MB |
|---|---|---|
| Guest memory of pictures the host draws | 185 MB | 22 MB |
| Openings, median of nine (Mac) | 1.75 s | 1.44 s |
| Largest footprint of the page (simulator) | 1.9 to 2.2 GB | 1.53 GB |

Two of the nine, Settings and Aurora Store, opened more slowly than before. An iPhone ends a page at about 2 GB. On a real iPhone the page was still ended twice, see below.

### On an iPhone 18 Pro (2026-12-24)

iOS 27.2.1, in the iPhone app's web view, the phone that is published now (1206x2436, 60 Hz, 832 MiB). One run each unless noted.

| | |
|---|---|
| First start: machine / first picture / network | 16.8 s / 18.5 s / 26.3 s |
| A later start: machine / first picture / network | 0.57 s / 1.5 s / 5.9 s |
| One save | 608 ms, 1.01 GB |
| Opening an app, Android's own time | 0.7 to 3.5 s |
| Opening an app, until the picture is still | 1.3 to 5.0 s |
| Touch to the next picture, 27 taps | median 54 ms, 81 ms at most, but for one of 604 ms as a save began |
| The recents key | gaps of 233 to 500 ms in 5 of 6 taps |

iOS ended the page twice: after 11 apps (58 s) and after 19 (107 s). No error came before; memory is the likely cause, but it was not measured. The simulator did not show this.

A finger that rests on a button of the Clock app: the app's first frame started after 109 to 132 ms (12 presses, desktop Chrome), as Android waits 100 ms for a scroll to begin. With `config_tapTimeoutMillis` at 32 ms it started after 43 to 60 ms (5 presses). With the animation scales at 0.5, going home settled after 640 to 985 ms instead of 740 to 1390 ms. Neither is in the published phone.
