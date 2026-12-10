## Version 35
 * move all image files to gresources
 * timeouts cleanup
## Version 34
 * Google Cast support: play/pause, previous/next track, volume, media progress (seek) and what is playing for Chromecast, Google TV, Nest speakers and speaker groups (local network, no dependency)
 * Philips Hue desktop sync: "Sync only while media plays" - the screen sync waits for sound or an MPRIS player, stops after the media ended, and puts the lights back to how they were (also when switched off by hand, on shutdown, or after a lost connection)
 * Philips Hue desktop sync: robust black bar detection (noise, logos, subtitles), the previous detector stays selectable
 * Philips Hue desktop sync: a failed DTLS handshake is retried and reported instead of leaving a stream that shows nothing
 * discover devices on the local network with built-in mDNS queries, avahi-browse is no longer needed
 * fix DTLS handshake retry failing with "stream has a pending operation"
 * get rid of Shexli warnings: EGO-A-001 and EGO-P-007
 * fix shelly newer fw (2.x) may use a non-numeric nonce
 * bug fixes and miscellaneous improvements
## Version 33
 * Philips Hue smooth sync screen (thx dhiegosilva)
 * Nanoleaf smooth sync screen (thx dhiegosilva)
 * improved black border detection while syncing (thx dhiegosilva)
 * hide specific Philips Hue zones or rooms
 * fix scaled multimonitor setup in screen sync
 * fix dispalys indexing
## Version 32
 * sort scenes alphabetically
 * panel icon: Use a symbolic icon that follows the panel text color
 * plugin icons: Draw the logos as filled shapes
 * use destroy instead of clearInstance
## Version 31
 * fix proper disconnecting menu rebuild timer
## Version 30
 * API: fix Philips Hue bridge and its desktop sync instance share the same name
 * home assistant: allow to switch from blacklist to whitelist
 * fix stopping nanoleaf screen-mirror on swithing color or temperature
 * miscellaneous fixes and leaks fixes
## Version 29
 * fix timers
## Version 28
 * add GNOME 51 to metadata
 * change api settings to be expander row
 * rediscover devices IP if changed
 * nanoleaf screen-mirror reconnecting on error
 * fix notification, no collisons on uuid generation
## Version 27
 * REST API added
 * catch error on synchronous sending
## Version 26
 * bug fixes
## Version 25
 * fix hidden items loading
## Version 24
 * home-assistant: fix ssl
 * fix storing settings
## Version 23
 * Gnome 50 support
## Version 22
 * show only useful up/down button
 * home assistant: fix plugin not loading
## Version 21
 * add dark mode support (thx sidevesh)
 * home assistant: option to hide items
## Version 20
 * fix and simplify checking for avahi-browse
## Version 19
 * improve UX of device discovering
 * Updates German translation
 * fix empty prefs page on Gnome 49.2
## Version 18
 * colorize brightness icon if available
## Version 17
 * add icons to group sliders if needed
 * fix _all_ group refreshing
## Version 16
 * Home assistant - add switch support
 * fix unselect button
 * fix color picker not showing without color temperature
 * fix screen scaling detection
## Version 15
 * Philips Hue Bridge Pro support
 * bug fix
## Version 14
 * Gnome 49 support
 * a device without controls can not be selected
 * fix saved menu selecting
 * fix scenes in universal menu
## Version 13
 * Smart Home Universal menu plugin added
 * if there is only one group, remove all groups item
 * option to remember opened submenu
 * bug fixes
## Version 12
 * Philips Hue and Home Assistant notification lights support
 * option to stop light synchronization on shutdown
 * option to turn off lights on shutdown
 * bug fixes
## Version 11
 * improve process of adding Philips Hue bridge
 * bug fixes
## Version 10
 * enlarge up/down icon on hover
 * option to reduce panel icon padding
 * bug fixes
## Version 9
 * Nanoleaf screen sync/mirror feature
 * Polish translation
 * black borders detection improved
 * Notebook mode (Philips Hue, Nanoleaf)
 * bug fixes
## Version 8
 * Home Assistant: fix scenes not showing in menu
 * improved and fixed menu clearing and signal disconnecting
## Version 7
 * philips hue screen/display sync support
 * Gnome 48 support
 * bug fixes
## Version 6
 * Home Assistant URL support
 * Shelly devices support
 * bug fixes
## Version 5
 * Home Assistant support to turn on lights on login
 * Desktop sync support to turn on lights on login
 * Czech translation fixes
 * bug fixes
## Version 4
 * Home Assistant support (lights and covers)
 * German translation
## Version 3
 * fix timers
## Version 2
 * fix typos in Czech translation
 * change spawn command to GLib.get_host_name
 * properly destroy unused objects
## Version 1
 * initial versions
 
