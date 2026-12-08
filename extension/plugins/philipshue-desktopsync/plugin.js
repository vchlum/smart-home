'use strict';

/**
 * extension smart-home
 * JavaScript Philiops hue Deskto sync
 *
 * @author Václav Chlumský
 * @copyright Copyright 2025, Václav Chlumský.
 */

 /**
 * @license
 * The MIT License (MIT)
 *
 * Copyright (c) 2025 Václav Chlumský
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */

import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Utils from '../../utils.js';
import * as SmartHomePanelMenu from '../../smarthome-panelmenu.js';
import * as BridgeApi from '../philipshue-bridge/api.js';
import * as TrackCursor from './track-cursor.js';
import * as SyncMusic from './sync-music.js';
import * as SyncScreen from './sync-screen.js';
import * as HueModel from '../../screen-sync/huesync-model.js';
import * as MediaWatcher from '../../screen-sync/media-watcher.js';
import * as LightSnapshot from '../../screen-sync/light-snapshot.js';
import * as ScreenGeometry from '../../screen-geometry.js';

const MEDIA_RETRY_MS = 30000;      /* while another application streams to the area: look again this often */
/* the bridge runs its own "when syncing stops" action (Hue app setting, not in the API) about
 * 1.7 s after a stream ends; the lights are restored after it, so that action does not override them */
const RESTORE_DELAY_MS = 3000;

export const Plugin =  GObject.registerClass({
    GTypeName: "PhilipsHueDesktopSync",
}, class Plugin extends SmartHomePanelMenu.SmartHomePanelMenu {

    _init(id, pluginName, metadata, mainDir, settings, openPref) {
        this.id = id;
        this._connectionTimeout = Utils.PHILIPSHUEBRIDGE_DEFAULT_TIMEOUT;
        this._notebookMode = false;
        this._darkFade = HueModel.DARK_FADE_DEFAULT;
        this._blackBars = HueModel.BLACK_BAR_DEFAULT;
        this._mediaOnly = false;        /* "Sync only while media plays" (prefs) */
        this._mediaArmed = null;        /* switch id of the screen sync waiting for / following media */
        this._mediaRearm = null;        /* switch id to follow media with again once the bridge is back */
        this._mediaRefreshing = false;  /* a start waits for fresh area data */
        this._mediaRetryTimer = null;   /* looks again while another application uses the area */
        this._mediaWatcher = null;
        this._mediaPausing = false;     /* we stopped the stream because the media stopped */
        this._mediaStarting = false;    /* waiting for the light snapshot before streaming */
        this._lightSnapshot = null;     /* the lights before the media-triggered sync */
        this._snapshotTimer = null;     /* gives up waiting for the light snapshot */
        this._restoreTimer = null;      /* puts the lights back after the sync */
        this._restoreQueue = [];        /* lights the restore has not reached yet */
        this._streamedAreaId = null;    /* entertainment area of the last started stream */
        this._streamRetries = 0;        /* restarts after a failed DTLS handshake */
        this._streamFailedSignal = null;
        this._bridgeSignals = [];
        this._sortByName = false;
        super._init(id, pluginName, metadata, mainDir, settings, openPref);

        this._brightness = 0.5;
        this._intensity = 0.5;
        this._firstTime = true;
        this._displays = [];
        this._physicalSizes = {};
        this.miscStorage = this.readSettingsMiscellaneous();
    }

    settingRead(needsRebuild) {
        if (!this._pluginSettings[this.id]) {
            return needsRebuild; //device is being removed
        }

        if (this._pluginSettings[this.id]['connection-timeout'] !== undefined) {
            this._connectionTimeout = Number(this._pluginSettings[this.id]['connection-timeout']);

            if (this._bridge) {
                this._bridge.setConnectionTimeout(this._connectionTimeout);
            }
        }

        if (this._pluginSettings[this.id]['on-login']) {
            this._onLoginSettings = JSON.parse(this._pluginSettings[this.id]['on-login']);
        }

        if (this._pluginSettings[this.id]['notebook-mode'] !== undefined) {
            this._notebookMode = this._pluginSettings[this.id]['notebook-mode'] === 'true';
        }

        this._darkFade = this._pluginSettings[this.id]['dark-fade'] ?? HueModel.DARK_FADE_DEFAULT;
        this.streamer?.setDarkFade?.(this._darkFade);

        this._blackBars = this._pluginSettings[this.id]['black-bars'] ?? HueModel.BLACK_BAR_DEFAULT;
        this.streamer?.setBlackBars?.(this._blackBars);

        const mediaOnly = this._pluginSettings[this.id]['media-only'] === 'true';
        if (mediaOnly !== this._mediaOnly) {
            this._mediaOnly = mediaOnly;
            if (!mediaOnly) {
                this._mediaOptionOff();
            }
        }

        /* the related Philips Hue bridge (same bridge ID) may have changed
         * its IP address - apply it to the running connection too */
        if (this._pluginSettings[this.id]['ip'] !== undefined) {
            this._applyBridgeIp(this._pluginSettings[this.id]['ip']);
        }

        this.miscStorage = this.readSettingsMiscellaneous();

        return needsRebuild;
    }

    preparePlugin() {
        let signal;

        this._timers = [];
        this._ip = this._pluginSettings[this.id]['ip'];
        this._userName = this._pluginSettings[this.id]['username'];
        this._clientKey = this._pluginSettings[this.id]['clientkey'];
        this._bridgeName = this._pluginSettings[this.id]['name'];

        this._bridge = new BridgeApi.PhilipsHueBridge({
            ip: this._ip,
            username: this._userName,
            clientkey: this._clientKey
        });

        this._bridge.setConnectionTimeout(this._connectionTimeout);

        signal = this._bridge.connect(
            'entertainment-data',
            () => {
                this.data = {'config': {}, 'devices': {}, 'groups': {}};
                this._entertainments = {};

                this._entertainmentData = this._bridge.data['data'];
                this._createData();
                this._updateData(this._entertainmentData);
                this._preParseData(this._entertainmentData);

                for (let id in this._entertainments) {
                    let item = this.parseEntertainment(this._entertainments[id]);
                    if (item) {
                        this.data['devices'][id] = item;
                    }
                }

                this.dataReady();

                if (this._firstTime) {
                    this._runOnStart();
                    this._firstTime = false;
                }

                this._rearmMedia();
                this._mediaRefreshed();
            }
        );
        this._bridgeSignals.push(signal);

        signal = this._bridge.connect(
            'stream-disabled',
            () => {
                /* a duplicate or late answer: there is no stream of ours it could be about */
                if (!this.streamer) {
                    Utils.logDebug('stream-disabled without a running stream, ignored.');
                    return;
                }

                this._destroyStreamer();

                /* The area data cached before may say "active" (refreshed while streaming, e.g. by
                 * opening the menu): it would look like another application streams and keep
                 * "Sync only while media plays" from ever starting again. */
                this._markAreaInactive(this._streamedAreaId);

                /* "Sync only while media plays": stopped by us (media stopped) or restarting for
                 * another area is expected; the bridge ending it ends the waiting too */
                if (this._mediaPausing) {
                    this._mediaPausing = false;
                } else if (this._mediaArmed && !this.restartFunction) {
                    Utils.logDebug('media sync: stream ended by someone else, no longer following media');
                    this._disarmMedia(false, true);
                }

                /* whoever ended it (media stopped, user switched off, bridge): the lights go back to
                 * how they were before the media-triggered sync; nothing to do without a snapshot */
                if (!this.restartFunction) {
                    this._restoreLights();
                }

                if (this.restartFunction) {
                    this.restartFunction();
                }

                this._updateData(this._entertainmentData);
                this.dataReady();
            }
        );
        this._bridgeSignals.push(signal);

        signal = this._bridge.connect(
            'lights-snapshot',
            () => this._lightsSnapshotReceived()
        );
        this._bridgeSignals.push(signal);

        signal = this._bridge.connect(
            'connection-problem',
            () => {
                if (this.streamer) {
                    this._destroyStreamer();
                }

                /* a lost connection is not a decision of the user: follow the media again once the
                 * bridge answers (see _rearmMedia), with the lights remembered before the sync */
                const followMedia = this._mediaArmed;
                this._disarmMedia(false, true);
                this._mediaRearm = followMedia;

                this._updateData(this._entertainmentData);
                this.dataReady();

                this.connectionClosed();
            }
        );
        this._bridgeSignals.push(signal);

        signal = this._bridge.connect(
            'event-stream-data',
            this._handleEventStreamData.bind(this)
        );
        this._bridgeSignals.push(signal);

        this._screenGeometry = new ScreenGeometry.ScreenGeometry();
        this._screenGeometrySignal = this._screenGeometry.connect(
            'changed',
            () => this._refreshPhysicalSizes()
        );
        this._refreshPhysicalSizes();

        Utils.logDebug(`Philips Hue desktop sync ${this.id} ready.`);
    }

    /**
     * Reads the physical resolution of the monitors from mutter (async)
     * and updates the display labels.
     *
     * @method _refreshPhysicalSizes
     * @private
     */
    async _refreshPhysicalSizes() {
        const screenGeometry = this._screenGeometry;
        let sizes;

        try {
            sizes = await screenGeometry.getPhysicalSizes();
        } catch (e) {
            Utils.logDebug(`Philips Hue desktop sync: physical monitor sizes unavailable: ${e}`);
            return;
        }

        /* destroyed or replaced meanwhile */
        if (screenGeometry !== this._screenGeometry) {
            return;
        }

        this._physicalSizes = sizes;

        let changed = false;
        for (const id of this._displays) {
            const device = this.data?.['devices']?.[id];
            if (!device) {
                continue;
            }

            const name = this._displayName(Number(id.split(':')[1]));
            if (device['name'] !== name) {
                device['name'] = name;
                changed = true;
            }
        }

        if (changed) {
            this.dataReady();
        }
    }

    /**
     * Label of the display: index and physical resolution.
     *
     * @method _displayName
     * @param {Number} i gnome-shell monitor index
     * @return {String}
     * @private
     */
    _displayName(i) {
        let size = this._physicalSizes[i];

        if (!size) {
            /* mutter data not available (yet): logical size x scale,
             * correct with the logical layout mode */
            const geometry = global.display.get_monitor_geometry(i);
            const scale = global.display.get_monitor_scale(i);
            size = {
                width: Math.round(geometry.width * scale),
                height: Math.round(geometry.height * scale),
            };
        }

        return `${this._("Display")} ${i}: ${size.width}x${size.height}`;
    }

    _createData() {
        this.data['groups']['syncdesktop-control'] = {
            'name': `${this._('Desktop Sync')} ${this._bridgeName}`,
            'section': 'static',
            'icon': "HueIcons/roomsMancave.svg",
            'capabilities': []
        };

        this.data['groups']['syncdesktop-mode'] = {
            'name': this._('Mode'),
            'section': 'static',
            'icon': "HueIcons/tabbarAutomation.svg",
            'capabilities': ['text', 'icon']
        };

        this.data['groups']['syncdesktop-entertainment-areas'] = {
            'name': this._('Entertainment areas'),
            'section': 'static',
            'icon': "HueIcons/otherWatchingMovie.svg",
            'capabilities': ['text']
        };

        this.data['devices']['sync-screen'] = {
            'type': 'device',
            'name': this._("Screen"),
            'section': 'static',
            'capabilities': ['switch'],
            'groups': ['syncdesktop-mode'],
            'switch': false,
            'icon': "HueIcons/otherWatchingMovie.svg"
        }

        this._displays = [];
        let n_monitors = global.display.get_n_monitors();
        if (n_monitors > 1) {
            for (let i = 0; i < n_monitors; i++) {
                let id = `sync-screen:${i}`;
                this._displays.push(id);

                this.data['devices'][id] = {
                    'type': 'device',
                    'name': this._displayName(i),
                    'section': 'static',
                    'capabilities': ['switch'],
                    'groups': ['syncdesktop-mode'],
                    'switch': false,
                    'icon': "HueIcons/otherWatchingMovie.svg"
                }
            }
        }

        this.data['devices']['sync-music'] = {
            'type': 'device',
            'name': this._("Music"),
            'section': 'static',
            'capabilities': ['switch'],
            'groups': ['syncdesktop-mode'],
            'switch': false,
            'icon': "HueIcons/otherMusic.svg"
        }

        this.data['devices']['sync-cursor'] = {
            'type': 'device',
            'name': this._("Track cursor"),
            'section': 'static',
            'capabilities': ['switch'],
            'groups': ['syncdesktop-mode'],
            'switch': false,
            'icon': "HueIcons/routinesLocation.svg"
        }

        this.data['devices']['brightness'] = {
            'type': 'device',
            'name': this._("Brightness"),
            'section': 'static',
            'capabilities': ['brightness', 'icon'],
            'groups': ['syncdesktop-control'],
            'brightness': this._brightness,
            'icon': "HueIcons/routinesDaytime.svg"
        }

        this.data['devices']['intensity'] = {
            'type': 'device',
            'name': this._("Intensity"),
            'section': 'static',
            'capabilities': ['position', 'icon'],
            'groups': ['syncdesktop-control'],
            'position': this._intensity,
            'icon': "HueSyncbox/intensity-high.svg"
        }
    }

    /**
     * The stream of an area ended: its cached entertainment data must not report it as active.
     *
     * @method _markAreaInactive
     * @param {String} areaId entertainment area
     * @private
     */
    _markAreaInactive(areaId) {
        for (let d of this._entertainmentData ?? []) {
            if (d['type'] === 'entertainment_configuration' && d['id'] === areaId) {
                d['status'] = 'inactive';
            }
        }
    }

    _updateData(data) {
        let id;
        this._someStreamAcive = false;
        this._activeStream = null;
        let activeEntertainmentName = this._("Entertainment areas");

        this._requestedAreaId = this.miscStorage['streamingID'];

        if (this.miscStorage['brightness'] !== undefined) {
            this._brightness = parseFloat(this.miscStorage['brightness']);
        }

        if (this.miscStorage['intensity'] !== undefined) {
            this._intensity = parseFloat(this.miscStorage['intensity']);
        }

        for (let d of data) {
            if (d['type'] === 'entertainment_configuration') {
                if (d['id'] === this._requestedAreaId) {
                    activeEntertainmentName = d['metadata']['name'];
                }

                if (d['status'] === 'active') {
                    this._someStreamAcive = true;
                    this._activeStream = d['id'];
                }
            }
        }

        this.data['devices']['brightness']['brightness'] = this._brightness;
        this.data['devices']['intensity']['position'] = this._intensity;

        this.data['groups']['syncdesktop-entertainment-areas']['name'] = activeEntertainmentName;
        this.data['groups']['syncdesktop-mode']['name'] = this._('Mode');
        this.data['groups']['syncdesktop-mode']['icon'] = "HueIcons/tabbarAutomation.svg";

        if (this.streamer) {
            switch(this.streamer['name']) {
                case 'sync-screen':
                    if (this._streamParameter !== undefined && this._streamParameter !== null) {
                        this.data['groups']['syncdesktop-mode']['name'] = `${this._('Display')}: ${this._streamParameter}`;
                    } else {
                        this.data['groups']['syncdesktop-mode']['name'] = this._('Screen');
                    }
                    this.data['groups']['syncdesktop-mode']['icon'] = "HueIcons/otherWatchingMovie.svg";
                    break;
                case 'sync-music':
                    this.data['groups']['syncdesktop-mode']['name'] = this._('Music');
                    this.data['groups']['syncdesktop-mode']['icon'] = "HueIcons/otherMusic.svg";
                    break;
                case 'sync-cursor':
                    this.data['groups']['syncdesktop-mode']['name'] = this._('Track cursor');
                    this.data['groups']['syncdesktop-mode']['icon'] = "HueIcons/routinesLocation.svg";
                    break;
            }
        }

        if (this._intensity >= 0.75) {
            this.data['devices']['intensity']['icon'] = "HueSyncbox/intensity-intense.svg";
        } else if (this._intensity >= 0.50) {
            this.data['devices']['intensity']['icon'] = "HueSyncbox/intensity-high.svg";
        } else if (this._intensity >= 0.25) {
            this.data['devices']['intensity']['icon'] = "HueSyncbox/intensity-moderate.svg";
        } else {
            this.data['devices']['intensity']['icon'] = "HueSyncbox/intensity-subtle.svg";
        }

        if (this._brightness >= 0.66) {
            this.data['devices']['brightness']['icon'] = "HueIcons/routinesDaytime.svg";
        } else if (this._brightness >= 0.33) {
            this.data['devices']['brightness']['icon'] = "HueIcons/presetsDimmerDimup.svg";
        } else {
            this.data['devices']['brightness']['icon'] = "HueIcons/presetsDimmerDimdown.svg";
        }
    
        this.data['devices']['sync-screen']['switch'] = false;
        this.data['devices']['sync-music']['switch']  = false;
        this.data['devices']['sync-cursor']['switch']  = false;

        for (let id of this._displays) {
            this.data['devices'][id]['switch'] = false;
        }

        if (this.streamer) {
            if (this._streamParameter !== undefined && this._streamParameter !== null) {
                id = `${this.streamer['name']}:${this._streamParameter}`;
            }   else {
                id = this.streamer['name'];
            }
            this.data['devices'][id]['switch'] = true;
        } else if (this._mediaArmed && this.data['devices'][this._mediaArmed]) {
            /* waiting for media: the switch stays on, the mode says why nothing is streaming */
            this.data['devices'][this._mediaArmed]['switch'] = true;
            this.data['groups']['syncdesktop-mode']['name'] = `${this._('Screen')}: ${this._('waiting for media')}`;
            this.data['groups']['syncdesktop-mode']['icon'] = "HueIcons/otherWatchingMovie.svg";
        }
    }

    _handleEventStreamData() {
        for (let update of this._bridge.data) {
            if (update['data'] === undefined) {
                return;
            }

            for (let data of update['data']) {
                let activeStreamerData = data['active_streamer'];
                if (activeStreamerData && data['id'] === this._requestedAreaId) {
                    if (this.streamer) {
                        this.streamer.connectStream();
                        this._bridge.stopEventStreamRequest();
                    }
                }
            }
        }
    }

    _preParseData(data) {
        let id;

        for (let d of data) {
            if (d['type'] === 'entertainment_configuration') {
                id = d['id'];
                this._entertainments[id] = d;
            }
        }
    }

    parseEntertainment(data) {
        let out = {};

        out = {
            'type': 'device',
            'section': 'static',
            'name': data['metadata']['name'],
            'capabilities': ['activate'],
            'groups': ['syncdesktop-entertainment-areas'],
            'icon': "HueIcons/otherWatchingMovie.svg"
        };

        return out;
    }

    disconnectBridgeSignals() {
        while (this._bridgeSignals.length > 0) {
            let signal = this._bridgeSignals.pop();
            this._bridge.disconnect(signal);
        }
    }

    /**
     * Discovers Philips Hue bridges (mDNS and cloud) and reports the
     * current IP address of the bridge this desktop sync is bound to,
     * matched by its bridge ID (the settings key / this.id, shared with
     * the philipshue-bridge plugin).
     *
     * @method _discoverDeviceIp
     * @param {Function} callback called with { <bridgeId>: <ip> }
     * @private
     */
    _discoverDeviceIp(callback) {
        this._runDiscovery(new BridgeApi.DiscoveryPhilipsHueBridges(), (discovery) => {
            let result = {};

            for (let bridge of discovery.discoveredDevices) {
                if (! bridge['bridgeid'] || ! bridge['internalipaddress']) {
                    continue;
                }

                if (bridge['bridgeid'].toLowerCase() === this.id.toLowerCase()) {
                    result[this.id] = bridge['internalipaddress'];
                    break;
                }
            }

            callback(result);
        });
    }

    /**
     * @method _applyDeviceIp
     * @param {String} id settings key of the bridge
     * @param {String} ip new IP address
     * @private
     */
    _applyDeviceIp(id, ip) {
        this._applyBridgeIp(ip);
    }

    /**
     * Applies a new bridge IP address to the running connection.
     *
     * @method _applyBridgeIp
     * @param {String} ip new IP address
     * @private
     */
    _applyBridgeIp(ip) {
        if (! this._bridge || ! ip || this._ip === ip) {
            return;
        }

        this._ip = ip;
        this._bridge.ip = ip;
        this._bridge.stopEventStreamRequest();
        this._bridge.keepEventStreamRequest();
        this.requestData();
    }

    /**
     * Restarts event streams after the network has changed.
     *
     * @method restartEventStreams
     */
    restartEventStreams() {
        if (this._bridge) {
            this._bridge.restartEventStreamRequest();
        }
    }

    destroy() {
        Utils.logDebug(`Philips Hue desktop sync ${this.id} clearing.`);

        this.disconnectBridgeSignals();

        if (this._screenGeometry) {
            this._screenGeometry.disconnect(this._screenGeometrySignal);
            this._screenGeometry.destroy();
            this._screenGeometry = null;
        }

        if (this._onStartTimer) {
            GLib.Source.remove(this._onStartTimer);
            this._onStartTimer = null;
        }

        this._disarmMedia(false);

        if (this.streamer) {
            this._destroyStreamer();
            if (this._currentAreaId) {
                this._bridge.disableStreamDetached(this._currentAreaId);
            }
        }

        /* no restore here: it waits for the bridge's own stop action on a timer, which must not outlive disable */
        this._dropLightRestore();

        this._bridge.clear();
        this._bridge = null;

        super.destroy();
    }

    requestData() {
        this._bridge.getEntertainment();
    }

    _destroyStreamer() {
        if (this._streamFailedSignal) {
            this.streamer.disconnect(this._streamFailedSignal);
            this._streamFailedSignal = null;
        }

        this.streamer.destroy();
        this.streamer = null;
    }

    startStream() {
        if (! this._requestedAreaId) {
            Main.notify(
                "Smart Home",
                this._("Please select entertainment area first.")
            );
        }

        this._currentAreaId = this._requestedAreaId;
        this._streamedAreaId = this._currentAreaId;

        switch (this._featureId) {
            case 'sync-screen':
                this.streamer = new SyncScreen.SyncSceen(
                    this._ip,
                    this._userName,
                    this._clientKey,
                    this._currentAreaId,
                    this._entertainments[this._currentAreaId]['channels'],
                    this._streamParameter
                );
                this.streamer.setDarkFade(this._darkFade);
                this.streamer.setBlackBars(this._blackBars);
                break;
            case 'sync-music':
                this.streamer = new SyncMusic.SyncMusic(
                    this._ip,
                    this._userName,
                    this._clientKey,
                    this._currentAreaId,
                    this._entertainments[this._currentAreaId]['channels'],
                    this._streamParameter
                );
                break;
            case 'sync-cursor':
                this.streamer = new TrackCursor.TrackCursor(
                    this._ip,
                    this._userName,
                    this._clientKey,
                    this._currentAreaId,
                    this._entertainments[this._currentAreaId]['channels'],
                    this._streamParameter
                );
                break;
            default:
                break;
        }

        if (this.streamer) {
            this._bridge.keepEventStreamRequest();
            this.restartFunction = null;
            this.streamer.setParameters(this._brightness, this._intensity);
            this._streamFailedSignal = this.streamer.connect('stream-failed', (streamer) => {
                if (streamer === this.streamer) {
                    this._streamFailed();
                }
            });

            let timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                this._timers = Utils.removeFromArray(this._timers, timerId);
                this._bridge.enableStream(this._currentAreaId);
                return GLib.SOURCE_REMOVE;
            });
            this._timers.push(timerId);
        }
    }

    changeStream(id = null) {
        let current = this.streamer ? this.streamer['name'] : null;
        id = id ? id : current;

        this._featureId = id;

        if (! this._requestedAreaId) {
            Main.notify(
                "Smart Home",
                this._("Please select entertainment area first.")
            );

            return;
        }

        if (this.streamer) {
            if (id) {
                this.restartFunction = this.startStream;
            }
            /* a disable request may already be in flight (e.g. the user just
             * switched this off) - avoid sending a second, malformed request
             * with a stale/null area id, which would trigger a duplicate
             * 'stream-disabled' event and tear down the restarted stream */
            if (this._currentAreaId) {
                this._bridge.disableStream(this._currentAreaId);
                this._currentAreaId = null;
            }
        } else if (id) {
            this._streamRetries = 0;
            if (this._mediaOnly && id === 'sync-screen') {
                this._armMedia();
            } else {
                this.startStream();
            }
        }
    }

    /**
     * "Sync only while media plays": instead of streaming at once, wait for a media player to
     * play (see screen-sync/media-watcher.js). The lights stream while media plays and are handed
     * back (stream stopped) when it stops; the switch stays on until the user switches it off.
     *
     * @method _armMedia
     * @private
     */
    async _armMedia(quiet = false) {
        this._mediaArmed = (this._streamParameter !== undefined && this._streamParameter !== null)
            ? `sync-screen:${this._streamParameter}`
            : 'sync-screen';

        if (!this._mediaWatcher) {
            this._mediaWatcher = new MediaWatcher.MediaWatcher((active) => this._mediaChanged(active));
        }

        const watcher = this._mediaWatcher;
        await watcher.start();
        if (!this._mediaArmed || watcher !== this._mediaWatcher) {
            return;     /* switched off while looking for players */
        }

        if (watcher.active) {
            this._mediaStart();
        } else {
            if (!quiet) {
                Main.notify(
                    "Smart Home",
                    this._("Waiting for sound or media to play. The screen sync starts with the video, game or music.")
                );
            }
            /* after a lost connection: the lights of the interrupted sync (nothing otherwise) */
            this._restoreLights();
            this._updateData(this._entertainmentData);
            this.dataReady();
        }
    }

    /**
     * The bridge answers again after a lost connection: go back to following the media if the
     * sync was waiting for or following media before (and the user did not switch it off since).
     *
     * @method _rearmMedia
     * @private
     */
    _rearmMedia() {
        const id = this._mediaRearm;
        this._mediaRearm = null;
        if (!id || !this._mediaOnly || this._mediaArmed || this.streamer) {
            return;
        }

        const display = id.split(':')[1];
        this._streamParameter = display === undefined ? null : Number(display);
        Utils.logDebug(`media sync: bridge is back, following media again (${id})`);
        this._armMedia(true);
    }

    _mediaChanged(active) {
        Utils.logDebug(`media sync: media ${active ? 'playing' : 'stopped'}`);
        if (!this._mediaArmed) {
            return;
        }

        if (active) {
            this._mediaStart();
        } else if (this.streamer) {
            this._mediaStop();
        }
    }

    _mediaStart() {
        if (this.streamer || !this._requestedAreaId || this._mediaStarting) {
            Utils.logDebug(`media sync: not starting (streamer=${!!this.streamer}, area=${this._requestedAreaId}, starting=${this._mediaStarting})`);
            return;
        }

        /* the data says another application streams to this area: it may be out of date, or that
         * application may end soon, so ask the bridge and look again (see _mediaRefreshed) */
        if (this._someStreamAcive) {
            Utils.logDebug('media sync: the area looks busy, asking the bridge again');
            this._mediaRefresh();
            return;
        }

        /* remember the lights first: while streaming, the bridge ignores normal commands */
        this._mediaStarting = true;
        if (this._lightSnapshot) {      /* kept from an interrupted sync: that is the state to go back to */
            this._mediaStartNow();
            return;
        }
        this._bridge.getLights();
        this._snapshotTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
            this._snapshotTimer = null;
            this._mediaStartNow();      /* no answer: sync anyway, the lights just stay as they end */
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Ask the bridge for fresh area data because a start was blocked by "another stream is active".
     *
     * @method _mediaRefresh
     * @private
     */
    _mediaRefresh() {
        if (this._mediaRefreshing || this._mediaRetryTimer) {
            return;     /* already asked, or waiting to ask again */
        }
        this._mediaRefreshing = true;
        this.requestData();
    }

    /**
     * Fresh area data arrived. If a start was waiting for it: start when the area is free now, or
     * look again in MEDIA_RETRY_MS while the media still plays (the other application may end).
     *
     * @method _mediaRefreshed
     * @private
     */
    _mediaRefreshed() {
        if (!this._mediaRefreshing) {
            return;
        }
        this._mediaRefreshing = false;

        if (!this._mediaArmed || this.streamer || !this._mediaWatcher?.active) {
            return;
        }

        if (!this._someStreamAcive) {
            this._mediaStart();
            return;
        }

        Utils.logDebug(`media sync: the area is used by another application, looking again in ${MEDIA_RETRY_MS / 1000} s`);
        this._mediaRetryTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MEDIA_RETRY_MS, () => {
            this._mediaRetryTimer = null;
            if (this._mediaArmed && !this.streamer && this._mediaWatcher?.active) {
                this._mediaRefresh();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _lightsSnapshotReceived() {
        if (!this._mediaStarting) {
            return;
        }
        const area = (this._entertainmentData ?? []).find((d) => d['id'] === this._requestedAreaId);
        const ids = (area?.['light_services'] ?? []).map((s) => s['rid']);
        this._lightSnapshot = LightSnapshot.snapshotLights(this._bridge.data?.['data'], ids);
        this._mediaStartNow();
    }

    _mediaStartNow() {
        if (this._snapshotTimer) {
            GLib.Source.remove(this._snapshotTimer);
            this._snapshotTimer = null;
        }
        if (!this._mediaStarting) {
            return;
        }
        this._mediaStarting = false;
        if (!this._mediaArmed || this.streamer || this._someStreamAcive) {
            Utils.logDebug('media sync: start dropped, the state changed while waiting for the light snapshot');
            return;
        }

        this._featureId = 'sync-screen';
        this._streamRetries = 0;
        this.startStream();
    }

    /**
     * The bridge did not complete the DTLS handshake (the client already retried): start the
     * stream once more, then give up instead of leaving a stream that never shows anything.
     *
     * @method _streamFailed
     * @private
     */
    _streamFailed() {
        if (this._streamRetries < 1) {
            this._streamRetries++;
            Utils.logDebug('Hue stream: no handshake, starting the stream once more.');
            this.changeStream();
            return;
        }

        Utils.logError('Hue stream: the bridge did not accept the stream, giving up.');
        Main.notify("Smart Home", this._("The Hue bridge did not accept the stream."));

        if (this._mediaArmed) {
            this._mediaStop();      /* stays armed: the next media tries again */
        } else if (this._currentAreaId) {
            this.restartFunction = null;
            this._bridge.disableStream(this._currentAreaId);
            this._currentAreaId = null;
        }
    }

    /**
     * Put the lights back to how they were before the media-triggered sync (after the bridge
     * left streaming mode and applied its own stop action), one light every 110 ms: the bridge takes about 10 commands a second.
     *
     * @method _restoreLights
     * @private
     */
    _restoreLights() {
        const snapshot = this._lightSnapshot;
        this._lightSnapshot = null;
        if (!snapshot || snapshot.length === 0) {
            return;
        }

        this._restoreQueue = [...snapshot];
        const next = () => {
            this._restoreTimer = null;
            const s = this._restoreQueue.shift();
            if (!this._bridge || !s) {
                return GLib.SOURCE_REMOVE;
            }
            this._bridge.setLight(s.id, LightSnapshot.restoreBody(s), false);
            this._restoreTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 110, next);
            return GLib.SOURCE_REMOVE;
        };
        this._restoreTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RESTORE_DELAY_MS, next);
    }

    /**
     * Stop a restore in progress and forget the remembered lights.
     *
     * @method _dropLightRestore
     * @private
     */
    _dropLightRestore() {
        if (this._restoreTimer) {
            GLib.Source.remove(this._restoreTimer);
            this._restoreTimer = null;
        }

        this._lightSnapshot = null;
        this._restoreQueue = [];
    }

    /**
     * Takes the lights to put back on shutdown and stops a restore in progress: the lights
     * remembered for a running stream and the ones the restore had not reached yet.
     *
     * @method _takeLightsToRestore
     * @private
     * @return {Array} light snapshots
     */
    _takeLightsToRestore() {
        if (this._restoreTimer) {
            GLib.Source.remove(this._restoreTimer);
            this._restoreTimer = null;
        }

        const lights = new Map();
        for (const s of this._lightSnapshot ?? []) {
            lights.set(s.id, s);
        }
        for (const s of this._restoreQueue) {     /* earlier than the snapshot of a newer stream */
            lights.set(s.id, s);
        }
        this._lightSnapshot = null;
        this._restoreQueue = [];

        return [...lights.values()];
    }

    _mediaStop() {
        if (this._currentAreaId) {
            this._mediaPausing = true;
            this.restartFunction = null;
            this._bridge.disableStream(this._currentAreaId);
            this._currentAreaId = null;
        }
    }

    /**
     * Stop following media (switched off, option off, lost connection).
     *
     * @method _disarmMedia
     * @param {Boolean} refresh update the menu
     * @param {Boolean} keepSnapshot a stream is ending: keep the remembered lights, they are put
     *                  back when the bridge confirms it
     * @private
     */
    _disarmMedia(refresh = true, keepSnapshot = false) {
        const was = this._mediaArmed;
        this._mediaArmed = null;
        this._mediaRearm = null;
        this._mediaPausing = false;
        this._mediaStarting = false;
        this._mediaRefreshing = false;
        if (this._mediaRetryTimer) {
            GLib.Source.remove(this._mediaRetryTimer);
            this._mediaRetryTimer = null;
        }
        if (!keepSnapshot) {
            this._lightSnapshot = null;
        }
        if (this._snapshotTimer) {
            GLib.Source.remove(this._snapshotTimer);
            this._snapshotTimer = null;
        }
        if (this._mediaWatcher) {
            this._mediaWatcher.destroy();
            this._mediaWatcher = null;
        }

        if (was && refresh && this._entertainmentData) {
            this._updateData(this._entertainmentData);
            this.dataReady();
        }
    }

    /**
     * The option was switched off while the sync was waiting for media: start it right away.
     *
     * @method _mediaOptionOff
     * @private
     */
    _mediaOptionOff() {
        const waiting = this._mediaArmed && !this.streamer;
        this._disarmMedia();
        if (waiting) {
            this.changeStream('sync-screen');
        }
    }

    switchSingle(id, value) {
        let param = id.split(':');
        this._streamParameter = null;
        if (param[1]) {
            id = param[0];
            this._streamParameter = Number(param[1]);
        }

        if (! value) {
            switch (id) {
                case 'sync-screen':
                case 'sync-music':
                case 'sync-cursor':
                    /* a media-triggered stream that is running (or being stopped) hands the lights back */
                    this._disarmMedia(true, !!this._currentAreaId || this._mediaPausing);
                    if (this._currentAreaId) {
                        this._bridge.disableStream(this._currentAreaId);
                        this._currentAreaId = null;
                    }
                    break;
                default:
                    break;
            }
        }

        if (!this.streamer && this._someStreamAcive) {
            Main.notify(
                "Smart Home",
                this._("Some other stream is active. Disable it first.")
            );

            this.requestData();
            return;
        }

        if (value) {
            this.changeStream(id);
        }
    }

    switchGroup = this.switchSingle;

    brightnessSingle(id, value) {
        this._brightness = value;
        this.miscStorage["brightness"] = String(this._brightness);
        this.writeSettingsMiscellaneous(this.miscStorage);
        if (this.streamer) {
            this.streamer.setParameters(this._brightness, this._intensity);
        }

        this._updateData(this._entertainmentData);
        this.dataReady();
    }

    brightnessGroup = this.brightnessSingle;

    positionSingle(id, value) {
        this._intensity = value;
        this.miscStorage["intensity"] = String(this._intensity);
        this.writeSettingsMiscellaneous(this.miscStorage);
        if (this.streamer) {
            this.streamer.setParameters(this._brightness, this._intensity);
        }

        this._updateData(this._entertainmentData);
        this.dataReady();
    }

    positionGroup = this.positionSingle;

    sceneSingle(id, ids) {
        this._requestedAreaId = id;
        this.miscStorage["streamingID"] = String(this._requestedAreaId);
        this.writeSettingsMiscellaneous(this.miscStorage);

        this.changeStream();

        this.requestData();
    }

    sceneGroup = this.sceneSingle;

    _runOnStart() {
        if (!this._onLoginSettings) {
            return;
        }

        if (this._notebookMode && (! Utils.isExternalMonitorOn())) {
            return;
        }

        this._requestedAreaId = this._onLoginSettings['id'];
        if (this._requestedAreaId &&
            this._onLoginSettings['autostart-mode']) {

            if (this._activeStream === String(this._requestedAreaId)) {
                this._bridge.disableStream(this._activeStream);
            }

            this._onStartTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
                this._onStartTimer = null;

                this.miscStorage["streamingID"] = String(this._requestedAreaId);
                this.writeSettingsMiscellaneous(this.miscStorage);

                let param = this._onLoginSettings['autostart-mode'].split(':');
                this._streamParameter = null;
                if (param[1]) {
                    this._streamParameter = Number(param[1]);

                    if (! this._displays.includes(this._onLoginSettings['autostart-mode'])) {
                        this._streamParameter = null;
                    }
                }

                this.changeStream(
                    param[0]
                );
                this.requestData();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _runOnShutdown() {
        const areaId = this._currentAreaId;
        this._currentAreaId = null;

        this._shutdownRequests(this._bridge, areaId, this._takeLightsToRestore()).catch(
            e => Utils.logError(`Philips Hue desktop sync ${this.id} shutdown failed: ${e}`)
        );
    }

    /**
     * Stops the stream and puts the lights back, one request after another: the bridge ignores
     * light commands while the area streams and takes only about 10 commands a second.
     * Best effort, the session may end before all requests are sent. Stops at the first request
     * that fails, the bridge does not answer or is busy.
     *
     * @method _shutdownRequests
     * @param {Object} bridge kept for the requests, the plugin may be destroyed meanwhile
     * @param {String|null} areaId streaming entertainment area
     * @param {Array} lights light snapshots
     * @private
     */
    async _shutdownRequests(bridge, areaId, lights) {
        if (areaId) {
            Utils.logDebug(`Shutting down ${this.id} ${areaId}`);
            if (!await bridge.disableStreamDetached(areaId)) {
                return;
            }
        }

        /* the bridge leaves the lamps at the last streamed colour */
        for (const s of lights) {
            if (!await bridge.setLightDetached(s.id, LightSnapshot.restoreBody(s, 0))) {
                Utils.logDebug(`Philips Hue desktop sync ${this.id}: lights not restored, the bridge does not answer.`);
                return;
            }
        }
    }

    onShutdown = this._runOnShutdown;

    /**
     * Remove timers created by GLib.timeout_add
     * 
     * @method clearTimers
     */
    clearTimers() {
        for (let t of this._timers) {
            if (t) {
                GLib.Source.remove(t);
            }
        }

        this._timers = [];
    }
});
