# Kernel patches

`.github/workflows/kernel.yml` builds the kernel from the commit of [Aditya1404Sal/unkernel](https://github.com/Aditya1404Sal/unkernel) that wasmdroid uses, with these changes.

The patches (`*.patch`) are added to unkernel's own series for Linux:

| | |
|---|---|
| `swap.patch` | turns on swap and the multi-generational LRU, as on Android phones |
| `mlock.patch` | `mlock()` succeeds and does nothing: Android pins 74 MB of files, too much for a phone with 1 GB |
| `touch.patch` | the touchscreen has ten fingers instead of one |
| `stopper.patch` | one start in four hung in Safari: two tasks that resumed before their CPU's stopper queued its one work twice, which made it a loop without end. For upstream, too |
| `ondemand.patch` | a picture that the graphics module draws takes guest memory only while Android itself reads or writes it: 165 to 260 MB less on a phone of 1206x2436 |

`kwemu/translator.patch` changes unkernel's ARM64 translator: room for the code of a whole screen (32768 pairs of blocks, 1.25 M decoded instructions, 3072 modules per CPU), and what was compiled once compiles again soon after a restore. Its test of a full cache is larger by as much. The translator's own tests pass with it (`zig build test`; not compared with qemu).

The patches have the license of the code they change: GPL-2.0-only for Linux (`*.patch` here), GPL-2.0-or-later for the translator and the graphics module (`kwemu/`, `virgl/`). The text is in [LICENSE](LICENSE).

Binaryen 133, which that commit uses, deletes the memory fences of the kernel for more than one CPU ([unkernel pull request 411](https://github.com/pithings/unkernel/pull/411)); the workflow takes 134.a instead.

## Tried and left out

A faster ARM64 translator: the pull requests 98, 117, 237, 248, 252, 316, 318, 319 and 323 of [pithings/unkernel](https://github.com/pithings/unkernel), and on top of them the patches 0002 to 0004 and 0006 to 0009 of [InkShell](https://github.com/InkDOSHub/InkShell/tree/main/tools/jit2). A shell loop took about 18 to 20% less time, but opening Settings and Clock took the same, in Chromium on a Mac and in Safari of the iOS 27.3 simulator, and the page used about 170 MB more there. The diffs are in this repository's history (commit "Build the base initramfs first").
