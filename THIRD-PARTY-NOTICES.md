# Third-party software in ReDub

ReDub's own code is under the MIT license (see `LICENSE`). It comes with or uses the software below,
which keeps its own licenses.

## FFmpeg (GPL version 3)

ReDub includes FFmpeg, a separate program that ReDub runs to convert video and sound. It is free software
under the [GNU General Public License, version 3](https://www.gnu.org/licenses/gpl-3.0.html), with no warranty.
ReDub doesn't change it, and gets it from [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) 5.3.0.

| | Version | FFmpeg source code |
| --- | --- | --- |
| Windows | 6.1.1 essentials build, made by [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) | [Commit e38092ef93](https://github.com/FFmpeg/FFmpeg/commit/e38092ef93) ([download](https://github.com/FFmpeg/FFmpeg/archive/e38092ef93.zip)) |
| Linux | 7.0.2 static build, made by [John Van Sickle](https://johnvansickle.com/ffmpeg/) | [Release 7.0.2](https://github.com/FFmpeg/FFmpeg/tree/n7.0.2) ([download](https://ffmpeg.org/releases/ffmpeg-7.0.2.tar.xz)) |

In the installed app, the program is in `resources/app.asar.unpacked/node_modules/ffmpeg-static`. Its full license
and a list of the libraries built into it are next to it, in the files ending in `.LICENSE` and `.README`.

## Other software

| Software | License |
| --- | --- |
| [Electron](https://www.electronjs.org) | MIT. See `LICENSE.electron.txt` and `LICENSES.chromium.html` in the installed app. |
| [node-unrar-js](https://github.com/YuJianrong/node-unrar.js) | MIT, built from RARLAB's UnRAR source under the UnRAR license. It may be used to open RAR archives, never to recreate the RAR compression method. |
| [ws](https://github.com/websockets/ws), [yauzl](https://github.com/thejoshwolfe/yauzl), [electron-updater](https://github.com/electron-userland/electron-builder) | MIT |
| [Gabarito](https://fonts.google.com/specimen/Gabarito) font | SIL Open Font License 1.1. See `src/public/fonts/LICENSE-gabarito.txt`. |
| [cloudflared](https://github.com/cloudflare/cloudflared) | Apache 2.0. Not included: downloaded from its official release the first time you host. |
