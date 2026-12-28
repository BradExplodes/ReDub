<p align="center"><img src="src/public/art/icon.png" width="120" alt=""></p>
<h1 align="center">ReDub</h1>
<p align="center">Dub over video clips with your own voice, alone or with up to 7 friends.</p>

![The ReDub title screen](docs/title.png)

Pick a clip, choose your characters, and record their lines. Then sit back and watch what
you've made, and save it as a video.

ReDub is free and open source.

## Download

**[Download ReDub](https://github.com/BradExplodes/ReDub/releases/latest)** for 64-bit Windows or Linux.

**Windows:** get the `.exe` and run it. Windows may say **Windows protected your PC**, because the
installer isn't signed. If you downloaded it from the page above, choose **More info**, then **Run anyway**.

**Linux (beta):** get the `.AppImage`. In its file properties, allow it to run as a program, then open it.
In a terminal, that's `chmod +x ReDub-*.AppImage`. It's tested on Ubuntu 22.04 and 24.04.

When there's a new version, ReDub offers to update itself the next time you open it.

There's no Mac download yet, but friends on a Mac can join your game from their browser.

## Play

![Recording a line in the booth](docs/booth.png)

1. **Get a pack.** A pack is a clip with its lines ready to dub. ReDub doesn't come with any, so
   choose **Find packs** to download one from [GameBanana](https://gamebanana.com/games/20674), or
   drop a pack's folder, `.zip` or `.rar` on the window.
2. **Choose your characters.** The others keep their original voices.
3. **Record your lines.** Listen to the original, then start speaking when the marker reaches the
   waveform. Retake a line as often as you like.
4. **Watch it.** Adjust the sound, then save your video.

| Key | In the booth |
| --- | --- |
| Space | Record or stop |
| L | Hear the original line |
| ← → | Previous or next line |
| Esc | Cancel, or go back |

## Play with friends

![The host choosing who voices each character](docs/casting.png)

Choose **Multiplayer**, then **Create lobby**, and send your friends the link. They can play in a
browser with nothing to install, or type the code into ReDub.

- The host picks the pack and who voices who. Friends can share a character.
- In the ReDub app, use **Find packs** in the lobby or during casting to search and download
  packs while you wait. If sharing is on, new downloads appear in the host's pack list.
- You record one character at a time, or all at once if the host turns on
  **Record at the same time**.
- Nobody hears the recordings until the video is ready. Then you all watch it together.
- Friends using the ReDub app can share their packs with the host. A pack the host picks stays in
  the host's library. While it downloads, the host can pick a local pack and play it without
  interrupting the transfer. Turn off **Share my packs with the host** in the lobby if you'd rather not.

Only send the link to people you want in your game: anyone who has it can join while there's space.

## If something's wrong

- **Your voice sounds late in the video:** when playing alone, adjust **My timing** in the sound panel.
- **Your microphone picks up the video:** use headphones.
- **A pack has a greyed-out download button:** it isn't a `.zip` or `.rar`, so ReDub can't open it yet.
- **ReDub can't make a link, or it's slow:** choose **Connect directly instead**. ReDub asks your router to
  open a port, and closes it when the lobby ends, so nobody has to set anything up. Friends need the ReDub
  app and the code it shows. If your computer asks, allow ReDub through the firewall.
- **ReDub says the direct code only works at home:** your router or internet provider doesn't allow it.
  Turn on UPnP in the router's settings, or connect with something like Tailscale.

Found a bug? [Tell us about it](https://github.com/BradExplodes/ReDub/issues).

## Privacy

There are no accounts. When you play alone, your recordings stay on your computer. In multiplayer, the
host's computer runs the game, and voices and video pass between players through a free
[Cloudflare](https://www.cloudflare.com) link. The first time you host, ReDub downloads Cloudflare's
`cloudflared` program to make that link. If you connect directly instead, nothing goes through Cloudflare, but
your friends can see your IP address and the connection isn't encrypted. ReDub contacts GameBanana when you look for or download packs there, and
GitHub when it opens, to see if there's a new version.

## Credits and license

ReDub's code is under the [MIT license](LICENSE). It includes FFmpeg, which is under the GPL, and other
open source software listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

The music is “Small Towns Smaller Lives” and “Whatever” by HoliznaCC0, from the album
[Lo-fi and Chill](https://freemusicarchive.org/music/holiznacc0/lo-fi-and-chill/). You can turn it down or off in Settings.

Packs belong to the people who made them and the owners of their footage. ReDub is a separate project
from The Choicer Voicer, GameBanana and Cloudflare, and isn't endorsed by them.
