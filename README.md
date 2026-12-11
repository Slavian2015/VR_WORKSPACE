# VR Workspace

Your Linux desktop inside a 360° scene, seen through a phone in a VR headset.

![A monitor and six application windows hang around the viewer in three rows, over a 360° picture of a castle](docs/sphere.jpg)

The phone is only a display and a motion sensor. Your monitors, extra virtual monitors and single application
windows hang around you as curved panels; keyboard and mouse stay on the PC. Everything runs on your own PC and
network.

Built with an iPhone 15 Pro in a Gear VR shell and GNOME 46 on Wayland (Ubuntu 24.04). Chrome on Android works too.

## Features

- **Monitors**: the real ones and up to three virtual ones, placed, sized and curved as you like.
- **Application windows**: up to ten windows as panels of their own, started from a list of applications in the headset.
- **Input**: the PC's keyboard and mouse as usual, or a mouse and keyboard connected to the phone.
- **Backgrounds**: 360° photos and videos, or the phone's camera, to see the room and your keyboard.
- **Head movement**: lean toward a window to read it (the head's place is found from the phone's camera).
- **Sound**: the PC's sound on the phone, the phone's microphone as the PC's; GNOME notifications in the headset.
- **Recording** of what you see.
- **AI helper** (Claude): ask by voice to change settings, open and arrange windows, or look at what you mark with
  the mouse. It answers by voice.
- **Languages** of the headset's interface: English, Russian, French.

The list of applications in the headset, with your own field of favourites in the middle and the buttons for
recording, head movement, settings and switching off above it:

![The list of applications: icons around the viewer, four round buttons above them](docs/apps.jpg)

## Requirements

- GNOME 46 on Wayland.
- Node.js 22 or newer, ffmpeg, openssl, curl, Python 3 with GNOME bindings (`python3-gi`).
- GStreamer with VA-API (`vaapih264enc`, `vaapipostproc`, `pipewiresrc`) and PipeWire with `pactl`.
- A phone in a VR headset shell, on the same Wi-Fi as the PC (5 GHz).
- The PC's firewall open for TCP 8080, 8443, 8189 and UDP 8189.

## Install

1. Get the code:
   ```bash
   git clone https://github.com/Slavian2015/VR_WORKSPACE.git
   cd VR_WORKSPACE
   ```
2. Run the setup. No sudo; it is safe to run again:
   ```bash
   ./setup.sh
   ```
3. Log out and in. A headset icon appears in the top bar.
4. Optional, for the AI helper: `./setup-speech.sh` (speech on this PC, about 1 GB) and
   [Claude Code](https://claude.com/claude-code), signed in.

## Use

1. Click the headset icon and switch **VR Workspace** on.
2. Open **Settings** in the same menu and scan the QR code with the phone. The first time, follow "First time with
   this phone" there: the phone has to trust this PC once.
3. Tap the phone's screen and put it in the headset.
4. Switch VR Workspace off in the same menu when done.

## Keys

| Key | Does |
| --- | --- |
| Super | The list of applications, with buttons for recording, head movement, settings and off |
| Num Lock | Arranging: carry and resize panels with the mouse |
| Caps Lock | AI helper: speak and mark with the mouse; again to send |
| Insert | AI helper: a live talk, on and off |
| Scroll Lock | Record video |
| Ctrl+Alt+Backspace | Emergency: switch everything off |

Super, Num Lock, Caps Lock and Insert are taken only while a phone is connected.

## Documentation

- [The manual](docs/MANUAL.md): every feature and setting, Android, access from outside the home, troubleshooting,
  security, how it works.
- [All features with steps to check each by hand](FEATURES.md) (in Russian).
- Plans, in Russian: [the AI helper](ASSISTANT-PLAN.md), [Android apps in the sphere](ANDROID-PLAN.md).
- [The development stand](dev/README.md): how to try changes without touching your desktop.

## Security

Anyone on your network who has the link with its key can watch the desktop and work in the windows shown in the
headset. The key and the certificates are in `certs/`: never publish that folder. Details:
[Security](docs/MANUAL.md#security).

## Contributing

Issues and pull requests are welcome. Run `npm test` before sending a change, and try it on the
[development stand](dev/README.md), not on the desktop you work on.

## License

[Apache License 2.0](LICENSE). Copyright 2026 Slavian2015. Software of others that the setup scripts download is
listed in [NOTICE](NOTICE).
