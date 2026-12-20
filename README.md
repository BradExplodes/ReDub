# ReDub

Dub over video clips with your own voice. Pick a community dub pack, record each
line as the script scrolls past, then watch the premiere and save it as a video.

ReDub ships with no packs. You add your own.

## Run it

You need [Node.js](https://nodejs.org) 22 or newer.

    npm install
    npm start

`npm run dist` builds an installer for the system you're on.

## Playing

1. Add a pack: drop its folder or `.zip` on the window.
2. Choose which characters you're voicing. The others keep their original voices.
3. In the booth, each line first plays in full. Then press Space to record: after a short
   countdown, speak each word as it reaches the red line on the tape.
4. Watch the premiere, adjust the mix, and save the video.

The length of the countdown, and more, can be changed in Settings.

If your voice sounds late in the premiere, move **My timing** to the left.
Use headphones if your microphone picks up your speakers.

| Key | In the booth |
| --- | --- |
| Space | Record or stop |
| L | Hear the original line |
| H | Hear your take (turn this on in Settings) |
| ← → | Previous or next line (Enter also goes to the next) |
| Esc | Cancel |

## Dub pack format

A pack is a folder:

| File | |
| --- | --- |
| `dub_video.ogv` | The clip. Required. |
| `_backing_track.mp3` | Music and effects without the voices. Without it, ReDub mutes the video's sound under each dubbed line. |
| `_pack_info.ini` | `title`, `authors`, `icon` and `readme` |
| `01_Name.mp3` | One spoken line. `.wav` and `.ogg` also work. |
| `01_Name.txt` | Details for that line |
| `01_Name.png` | Picture for that line. Optional. |

Each line's `.txt` looks like this. Timestamps are in seconds, and a line can have several:

    [data]
    caption="How much?"
    image="01_Name.png"
    dub_timestamps=[3.886]
    dub_characters=["Charlie"]

## Code

- `src/main.js`: desktop window
- `src/server/`: reads packs, converts video, exports. Plain Node, with no Electron in it.
- `src/public/`: the game, in plain JavaScript. All artwork and sounds are made in code (`art.js`, `style.css`, `sfx.js`).

`npm test` runs the unit tests. `npm run test:e2e` plays through a pack with a fake microphone.

## License

MIT. The bundled FFmpeg program is GPL-licensed, and the fonts in `src/public/fonts`
use the SIL Open Font License. Dub packs belong to whoever made them and their footage.
