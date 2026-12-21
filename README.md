# ReDub

Dub over video clips with your own voice, alone or with up to 7 friends. Pick a community
dub pack, record each line, then watch the result and save it as a video.

ReDub ships with no packs. Find them in the app, or add your own.

## Run it

You need [Node.js](https://nodejs.org) 22 or newer.

    npm install
    npm start

`npm run dist` builds an installer for the system you're on.

## Playing

1. Get a pack: choose **Find packs** to download one from
   [GameBanana](https://gamebanana.com/games/20674), or drop a pack's folder, `.zip` or `.rar` on the window.
2. Choose which characters you're voicing. The others keep their original voices.
3. In the booth, listen to the original line, then record yours. Start speaking when the
   marker reaches the waveform. Retake it as often as you like.
4. Watch your video, adjust the sound, and save it.

If your voice sounds late in the video, adjust **My timing** in the sound panel there.
Use headphones if your microphone picks up your speakers.

| Key | In the booth |
| --- | --- |
| Space | Record or stop |
| L | Hear the original line |
| ← → | Previous or next line (Enter also goes to the next) |
| Esc | Cancel, or go back |

## Finding packs

**Find packs** lists the dub packs that people share for The Choicer Voicer on GameBanana.
Search them, sort them, and open one to see who made it, its licence, and a link to its page.
Download adds it to your library. ReDub checks each download against GameBanana's checksum
before adding it. Packs GameBanana marks for mature content have blurred pictures. Packs that
come as `.7z` files can't be added yet, so their download button is greyed out.

ReDub only contacts GameBanana while you're on that screen or downloading. Friends in a lobby
can't use it.

## Multiplayer

One person hosts. Choose **Multiplayer**, then **Create lobby**, and send friends the link.
They can open it in a browser with nothing to install, or type the code into ReDub.
Only the host needs the pack.

Friends who joined from ReDub share their packs with the host, shown with their name on them.
When the host picks one, the friend's ReDub sends it over (or the host downloads it from
GameBanana, if that's where it came from) and it stays in the host's packs. Friends can turn
off **Share my packs with the host** in the lobby.

- The host assigns the characters. Friends can share one, and **Everyone** has the whole lobby
  record every line together.
- Characters are recorded one at a time, in the order they first appear. The host can choose
  **Record at the same time** instead.
- Nobody hears anyone's takes until the video is ready. Then the host presses Play for everyone.
- If someone drops out, the host can wait, give their lines to someone else, or leave the
  original voices in.

### How friends connect

The host's computer runs the game. The link is a free [Cloudflare Quick Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/),
which needs no account. The first time you host, ReDub downloads Cloudflare's `cloudflared`
program and checks that it's the expected file. The link stops working when the lobby closes.

Anyone with the link can join while there's space, so only share it with people you want there.
Voices, video and game messages pass through Cloudflare on their way between players.
Cloudflare doesn't promise that these free links are always available.

If a link can't be made, choose **Use my own address**. Friends then need the ReDub app, and must
be on your home network or connected to you with something like Tailscale. The game uses port 47614.

## Dub pack format

A pack is a folder:

| File | |
| --- | --- |
| `dub_video.ogv` | The clip. Required. |
| `_backing_track.mp3` | Music and effects without the voices. Without it, ReDub mutes the video's sound under each dubbed line. |
| `_pack_info.ini` | `title`, `authors`, `icon` and `readme` |
| `01_Name.mp3` | One spoken line. `.wav` and `.ogg` also work. |
| `01_Name.txt` | Details for that line. `.ini` also works. |
| `01_Name.png` | Picture for that line. Optional. |

Each line's `.txt` looks like this. Timestamps are in seconds, and a line can have several:

    [data]
    caption="How much?"
    image="01_Name.png"
    dub_timestamps=[3.886]
    dub_characters=["Charlie"]

## Code

- `src/main.js`: desktop window
- `src/server/`: reads packs, converts video, runs lobbies, exports. Plain Node, with no Electron in it.
  `lobby.js` has the rules for casting and turns, `party.js` connects the players, and
  `gamebanana.js` finds and downloads packs.
- `src/public/`: the game, in plain JavaScript.

| Test | |
| --- | --- |
| `npm test` | The rules for lobbies, reading packs and finding them online |
| `npm run test:e2e` | Dubs a pack alone, with a fake microphone |
| `npm run test:party` | A three-player game |
| `npm run test:lobby` | An 8-player game with people joining late and dropping out |
| `npm run test:browse` | Finds and downloads a pack, from a stand-in for GameBanana |
| `npm run test:share` | A friend shares a pack with the host, who plays it |

All but the first need a pack in `example_dub_packs`, and the multiplayer ones use Microsoft Edge.
No test goes online, except `test:party -- --link`.
Add `-- --link` to `test:party` to play through a real Cloudflare link.

## License

MIT. The bundled FFmpeg program is GPL-licensed, and the fonts in `src/public/fonts`
use the SIL Open Font License. `.rar` files are opened with node-unrar-js (MIT), which is built
from RARLAB's UnRAR source under the UnRAR licence: it may be used to extract archives, never to make them. `cloudflared` is downloaded separately, under the Apache 2.0 license. Dub packs belong to whoever made them and their footage.
