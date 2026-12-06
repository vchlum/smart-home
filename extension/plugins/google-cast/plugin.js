'use strict';

/**
 * extension smart-home
 * JavaScript Google Cast.
 *
 * @author Václav Chlumský
 * @copyright Copyright 2026, Václav Chlumský.
 */

 /**
 * @license
 * The MIT License (MIT)
 *
 * Copyright (c) 2026 Václav Chlumský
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
import * as Utils from '../../utils.js';
import * as SmartHomePanelMenu from '../../smarthome-panelmenu.js';
import * as Api from './api.js';
import * as CastV2 from './castv2.js';

const GROUP_ICON = 'volume.svg';

/**
 * Speaker groups get the speakers icon, speakers the speaker icon,
 * everything else (TVs, dongles) the movie icon.
 *
 * @method iconForModel
 * @param {String} model the 'md' TXT record, e.g. "Chromecast", "Google Nest Mini"
 * @return {String} icon path relative to the media directory
 */
export function iconForModel(model) {
    if (/group/i.test(model ?? '')) {
        return 'speakers-group.svg';
    }

    if (/home|nest mini|nest audio|nest wifi|audio|speaker/i.test(model ?? '')) {
        return 'speaker.svg';
    }

    return 'HueIcons/otherWatchingMovie.svg';
}

/**
 * Smart Home class for controlling Google Cast devices.
 * Media buttons control the playback, slider sets the volume.
 *
 * @class Plugin
 * @constructor
 * @return {Object} instance
 */
export const Plugin =  GObject.registerClass({
    GTypeName: 'SmartHomeGoogleCast',
}, class Plugin extends SmartHomePanelMenu.SmartHomePanelMenu {

    _init(id, pluginName, metadata, mainDir, settings, openPref) {
        this.id = id;
        this._devices = {};
        this._devicesSignals = {};
        this._discovery = null;
        this._discoverySignal = null;
        this._prepared = false;
        super._init(id, pluginName, metadata, mainDir, settings, openPref);
    }

    settingRead(needsRebuild) {
        if (needsRebuild && this._prepared) {
            this._syncDevices();
        }

        return needsRebuild;
    }

    preparePlugin() {
        this.data = {'config': {}, 'devices': {}, 'groups': {}};
        this.data['config'] = {'_all_': {'name': this._("All rooms"), 'icon': GROUP_ICON}};

        this._syncDevices();

        this._prepared = true;
        Utils.logDebug(`Google Cast ready.`);
    }

    _deviceSettings() {
        let result = {};

        for (let id in this._pluginSettings) {
            if (id === '_general_') {
                continue;
            }

            if (! this._pluginSettings[id]['ip']) {
                continue;
            }

            result[id] = this._pluginSettings[id];
        }

        return result;
    }

    /**
     * Creates connections for new devices, drops the removed ones and
     * reconnects devices with changed address. Other settings (name, room)
     * only change the menu data.
     *
     * @method _syncDevices
     * @private
     */
    _syncDevices() {
        let deviceSettings = this._deviceSettings();

        for (let id in this._devices) {
            let s = deviceSettings[id];
            if (! s ||
                s['ip'] !== this._devices[id].ip ||
                (Number(s['port']) || CastV2.DEFAULT_PORT) !== this._devices[id].port) {

                this._removeDevice(id);
            }
        }

        for (let id in deviceSettings) {
            if (! this._devices[id]) {
                this._addDevice(id, deviceSettings[id]);
            } else if (deviceSettings[id]['connection-timeout'] !== undefined) {
                this._devices[id].setConnectionTimeout(Number(deviceSettings[id]['connection-timeout']));
            }
        }

        this._updateData();
    }

    _addDevice(id, s) {
        let device = new Api.CastDevice({
            id: id,
            ip: s['ip'],
            port: Number(s['port']) || CastV2.DEFAULT_PORT,
        });

        if (s['connection-timeout'] !== undefined) {
            device.setConnectionTimeout(Number(s['connection-timeout']));
        }

        this._devices[id] = device;
        this._devicesSignals[id] = [
            device.connect('status', () => this._deviceStatusChanged(id)),
            device.connect('connection-problem', () => this._deviceLost(id)),
        ];

        device.connectDevice();
    }

    _removeDevice(id) {
        if (! this._devices[id]) {
            return;
        }

        for (let signal of this._devicesSignals[id]) {
            this._devices[id].disconnect(signal);
        }
        delete this._devicesSignals[id];

        this._devices[id].clear();
        delete this._devices[id];
    }

    /**
     * Rebuilds this.data from the state of connected devices.
     *
     * @method _updateData
     * @private
     */
    _updateData() {
        let deviceSettings = this._deviceSettings();

        this.data['devices'] = {};
        this.data['groups'] = {};
        let rooms = {}; /* group -> what its devices play */

        for (let id in this._devices) {
            let device = this._devices[id];
            let s = deviceSettings[id];

            if (! s || ! device.isReady()) {
                continue;
            }

            let group = s['group'] || 'Google Cast';
            if (this.data['groups'][group] === undefined) {
                this.data['groups'][group] = {
                    'type': 'group',
                    'section': 'common',
                    'name': group,
                    'icon': GROUP_ICON,
                    /* in the universal menu only for rooms of cast devices alone */
                    'icon-exclusive': true,
                };
            }

            let capabilities = ['subtext'];
            if (! device.receiver.fixedVolume) {
                capabilities.push('volume');
            }
            if (device.media) {
                capabilities.push('media');
            }
            if (CastV2.seekable(device.media)) {
                capabilities.push('progress');
            }

            let nowPlaying = this._nowPlaying(id);
            let media = device.media;

            this.data['devices'][id] = {
                'type': 'device',
                'name': s['name'] || id,
                'section': 'common',
                'icon': iconForModel(s['model']),
                'capabilities': capabilities,
                'groups': [group],
                'playing': CastV2.isPlaying(device.media),
                'media_previous': CastV2.supports(device.media, CastV2.COMMAND_QUEUE_PREV),
                'media_next': CastV2.supports(device.media, CastV2.COMMAND_QUEUE_NEXT),
                'volume': device.receiver.muted ? 0 : device.receiver.volume,
                'subname': nowPlaying.label,
                /* the menu moves the progress on from the position at the monotonic time */
                'media_position': media?.currentTime ?? 0,
                'media_duration': media?.duration ?? 0,
                'media_rate': media?.playerState === 'PLAYING' ? media.playbackRate : 0,
                'media_time': media?.updated ?? 0,
            };

            let entry = {label: nowPlaying.label, playing: nowPlaying.playing};
            (rooms[group] ??= []).push(entry);
            (rooms['_all_'] ??= []).push(entry);
        }

        for (let group in this.data['groups']) {
            this.data['groups'][group]['subname'] = CastV2.summarize(rooms[group] ?? []);
        }
        this.data['config']['_all_']['subname'] = CastV2.summarize(rooms['_all_'] ?? []);
    }

    _deviceStatusChanged(id) {
        let before = this.data['devices'][id];
        let capabilitiesBefore = JSON.stringify(before?.['capabilities']);

        this._updateData();

        let after = this.data['devices'][id];
        if (! after) {
            return;
        }

        /* a new device in menu or a control appeared/disappeared */
        if (! before || capabilitiesBefore !== JSON.stringify(after['capabilities'])) {
            this._needsRebuild = true;
        }

        this.dataReady();
    }

    _deviceLost(id) {
        this._updateData();

        this.rediscoverDeviceIp();

        if (Object.keys(this.data['devices']).length === 0) {
            this.connectionClosed();
            return;
        }

        this._needsRebuild = true;
        this.dataReady();
    }

    requestData() {
        for (let id in this._devices) {
            if (this._devices[id].isConnected()) {
                this._devices[id].requestStatus();
            } else {
                this._devices[id].connectDevice();
            }
        }
    }

    /**
     * Connections opened before a network change may hang.
     *
     * @method restartEventStreams
     */
    restartEventStreams() {
        for (let id in this._devices) {
            this._devices[id].reconnect();
        }
        this._updateData();
    }

    /**
     * Finds the devices via mDNS by their cast UUID and updates IP address
     * and port in settings. A speaker group may change its port, so both
     * are written here and nothing is left for the parent class.
     *
     * @method _discoverDeviceIp
     * @param {Function} callback
     * @private
     */
    _discoverDeviceIp(callback) {
        this._cancelDiscovery();

        let discovery = new Api.DiscoveryGoogleCast();
        this._discovery = discovery;
        this._discoverySignal = discovery.connect('discoverFinished', () => {
            this._discovery = null;
            this._discoverySignal = null;

            let pluginSettings = this._settings.get_value(this.pluginName).deep_unpack();
            let changed = false;

            for (let id in discovery.discoveredDevices) {
                let found = discovery.discoveredDevices[id];
                let s = pluginSettings[id];

                if (! s || s['ip'] === undefined) {
                    continue;
                }

                if (s['ip'] !== found['ip'] || Number(s['port']) !== found['port']) {
                    Utils.logDebug(`Google Cast ${id}: address changed to ${found['ip']}:${found['port']}.`);
                    s['ip'] = found['ip'];
                    s['port'] = String(found['port']);
                    changed = true;
                }
            }

            if (changed) {
                this._settings.set_value(
                    this.pluginName,
                    new GLib.Variant(Utils.SETTINGS_PLUGIN_TYPE, pluginSettings)
                );
            }

            callback({});
        });
        discovery.discover();
    }

    /**
     * Stops a running discovery: its timer and socket must not outlive
     * the plugin.
     *
     * @method _cancelDiscovery
     * @private
     */
    _cancelDiscovery() {
        if (! this._discovery) {
            return;
        }

        this._discovery.disconnect(this._discoverySignal);
        this._discovery.cancel();
        this._discovery = null;
        this._discoverySignal = null;
    }

    clearInstance() {
        Utils.logDebug(`Google Cast clearing.`);

        this.cancelPendingRebuild();
        this._cancelDiscovery();

        for (let id in this._devices) {
            this._removeDevice(id);
        }
    }

    destroy() {
        this.clearInstance();
        super.destroy();
    }

    /**
     * What a device plays. A speaker playing within a speaker group knows
     * only the status text from the time the group started casting,
     * the group knows the current track.
     *
     * @method _nowPlaying
     * @param {String} id
     * @private
     * @return {Object} {label, playing}
     */
    _nowPlaying(id) {
        let device = this._devices[id];
        let app = device.receiver.app;
        let media = device.media;

        if (app && ! media) {
            let leader = this._playingGroupOf(id);
            if (leader) {
                app = leader.receiver.app;
                media = leader.media;
            }
        }

        return {label: CastV2.describe(app, media), playing: CastV2.isPlaying(media)};
    }

    /**
     * Speaker group with media that the device is a member of.
     *
     * @method _playingGroupOf
     * @param {String} id
     * @private
     * @return {Object|null} CastDevice
     */
    _playingGroupOf(id) {
        let own = CastV2.normalizeId(id);

        for (let groupId in this._devices) {
            let group = this._devices[groupId];
            if (groupId !== id && group.media && group.receiver?.app &&
                this._groupMembers(groupId).includes(own)) {
                return group;
            }
        }

        return null;
    }

    /**
     * Other devices of a speaker group (empty for a regular device).
     *
     * @method _groupMembers
     * @param {String} id
     * @private
     * @return {Array} cast UUIDs
     */
    _groupMembers(id) {
        let own = CastV2.normalizeId(id);
        return (this._devices[id]?.groupMembers ?? []).filter(m => m !== own);
    }

    /**
     * Devices a media command for more devices goes to. While a speaker
     * group casts, its members play the same session: a command sent to
     * the group and its members would e.g. skip more tracks at once.
     *
     * @method _mediaTargets
     * @param {Array} ids
     * @private
     * @return {Array}
     */
    _mediaTargets(ids) {
        let skip = new Set();

        for (let id of ids) {
            if (this._devices[id]?.media) {
                this._groupMembers(id).forEach(m => skip.add(m));
            }
        }

        return ids.filter(id => ! skip.has(CastV2.normalizeId(id)));
    }

    /**
     * Devices the volume of more devices is set on. The volume of a speaker
     * group rescales its members, so a group is left out if its members
     * get the volume directly.
     *
     * @method _volumeTargets
     * @param {Array} ids
     * @private
     * @return {Array}
     */
    _volumeTargets(ids) {
        let normalized = ids.map(id => CastV2.normalizeId(id));

        return ids.filter(id => ! this._groupMembers(id).some(m => normalized.includes(m)));
    }

    playPauseSingle(id) {
        this._devices[id]?.playPause();
    }

    /**
     * Pauses the group if anything in it plays, plays it otherwise.
     *
     * @method playPauseGroup
     */
    playPauseGroup(id, ids) {
        let devices = this._mediaTargets(ids).map(i => this._devices[i]).filter(d => d && d.media);
        let anyPlaying = devices.some(d => CastV2.isPlaying(d.media));

        for (let d of devices) {
            if (anyPlaying) {
                d.pause();
            } else {
                d.play();
            }
        }
    }

    nextSingle(id) {
        this._devices[id]?.next();
    }

    nextGroup(id, ids) {
        for (let i of this._mediaTargets(ids)) {
            this.nextSingle(i);
        }
    }

    previousSingle(id) {
        this._devices[id]?.previous();
    }

    previousGroup(id, ids) {
        for (let i of this._mediaTargets(ids)) {
            this.previousSingle(i);
        }
    }

    volumeSingle(id, value) {
        let device = this._devices[id];
        if (! device) {
            return;
        }

        if (device.receiver.muted && value > 0) {
            device.setMuted(false);
        }

        device.setVolume(value);
    }

    /**
     * @method seekSingle
     * @param {String} id
     * @param {Number} value 0..1 of the media length
     */
    seekSingle(id, value) {
        let device = this._devices[id];
        if (! device?.media?.duration) {
            return;
        }

        if (device.seek(value * device.media.duration)) {
            this._updateData();
            this.dataReady();
        }
    }

    volumeGroup(id, ids, value) {
        for (let i of this._volumeTargets(ids)) {
            this.volumeSingle(i, value);
        }
    }
});
