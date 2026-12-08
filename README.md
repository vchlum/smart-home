# Smart Home
![screenshot](screenshot.png)

## Gnome Shell extension
Smart Home is a Gnome Shell extension allowing to control multiple smart devices like Home Assistant, Philips Hue bridge, Philips Hue syncbox,  Google Cast devices, Ikea Dirigera, Nanoleaf devices, and Shelly devices. The extension requires local network connection.

The features overview:
 * Home Assistant
    - lights (brightness, color, temperature)
    - plugs
    - scenes
    - rolling blinds/covers
    - turn on lights on login
    - notification lights
 * Philips Hue Bridge
    - lights (brightness, color, temperature)
    - plugs
    - scenes, effects
    - turn on lights on login
    - notification lights
 * Philips Hue desktop sync
    - synchronize screen/display with lights
    - optionally only while media plays (sound or an MPRIS player); the lights return to their previous state afterwards
    - synchronize music with lights
    - synchronize cursor position with lights
    - start synchronizing on login
 * Philips Hue Syncbox
    - switch on/off
    - control synchronizing
    - select HDMI input
 * Google Cast (Chromecast, Google TV, Nest speakers, speaker groups, ...)
    - play/pause, previous/next track
    - volume
    - show what is playing
    - no Google account or cloud needed, talks to the devices directly on the local network
 * Nanoleaf
    - lights (brightness, color, temperature)
    - scenes
    - synchronize/mirror screen with devices
    - turn on lights on login
 * Ikea Dirigera
    - lights (brightness, color, temperature)
    - plugs
    - rolling blinds/covers
    - turn on lights on login
 * Shelly
    - Gen 1-4
    - lights (brightness, color, temperature)
    - plugs
    - rolling blinds/covers
    - show power consumption per device

## Smart Home Universal menu
Usually, each device has its own menu in the status bar. Devices like Home Assistant, Philips Hue Bridge, Google Cast, Ikea Dirigera, Nanoleaf, and Shelly can be merged into one Smart Home menu. Groups/Rooms with the same name are marged into one in the Smart Home menu. The device merging can be turned on/off in the settings per device.

## Troubleshooting
 1. If you are experiencing any trouble with the upgrade, try to log out and log in again.
 1. If your troubles persist, reset this extension by reseting key: "/org/gnome/shell/extensions/smart-home/" in gnome.
    * You can call: `dconf reset -f /org/gnome/shell/extensions/smart-home/` or use `dconf-editor`.
 1. Not vanishing your trouble, please file an issue on GitHub. If you can, please enable debug mode in the settings and attach the log file.
    * You can obtain the logfile like this: `journalctl -f /usr/bin/gnome-shell 2>&1 | grep "Smart Home" > smart-home.log`.

## Warning
This application makes use of fast changing light effects conditions alone, or in combination with certain content on the screen it may trigger previously undetected epileptic symptoms or seizures in persons who have no history of prior seizures or epilepsy.

## Supported Gnome Shell version
This extension supports Gnome Shell verison 46 and above.

## Installation from e.g.o
https://extensions.gnome.org/extension/7737/smart-home/

## Sync screen feature - example video
[![Smart Home Sync screen](https://img.youtube.com/vi/XOh_eLX8--c/0.jpg)](https://www.youtube.com/watch?v=XOh_eLX8--c)

## API
The extension can expose a small local HTTP API so any other application or script running on your machine (a launcher, a keyboard-shortcut daemon, a home-made plugin, a status bar widget, ...) can list and control the same devices the Smart Home panel menu controls - including turning the Philips Hue Desktop Sync on/off.

See the [API documentation](API.md) for details on available endpoints and usage examples.

## Manual installation

 1. `git clone https://github.com/vchlum/smart-home.git`
 1. `cd smart-home`
 1. `make build`
 1. `make install`
 1. Log out & Log in
 1. `gnome-extensions enable smart-home@chlumskyvaclav.gmail.com`

## Tests
  - `node --test tests/*.test.mjs` (Node 20.6 or newer, no dependencies; run with Node 24)
  - The plugin tests run the real Philips Hue desktop sync plugin against a fake bridge, with GNOME Shell and GIO replaced by small stubs (`tests/harness`)

## Linting
  - Install Node and npm, e.g. on Arch Linux: `sudo pacman -S nodejs npm`
  - Install ESLint and its plugins: `npm ci`
  - Run ESLint on the extension code: `npm run lint`
  - Any error or warning fails the run; CI runs the same check on every push and pull request to `main`
  - Fix the formatting issues ESLint can fix by itself: `npx eslint extension --fix`

## Install dependencies
  - These are only required to install from source
  - `make`
  - `gnome-shell` (`gnome-extensions` command)
  - `glib-compile-resources`
  - `libglib2.0-dev-bin`
  - `gettext`
