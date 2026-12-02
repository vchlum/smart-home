'use strict';

/**
 * extension smart-home
 * JavaScript Philips Hue sync screen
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
import * as Utils from '../../utils.js';
import * as Streamer from './streamer.js';
import * as SmoothSync from '../../screen-sync/smooth-sync.js';
import * as HueModel from '../../screen-sync/huesync-model.js';
import * as FastCapture from '../../screen-sync/fast-capture.js';
import * as ScreenGeometry from '../../screen-geometry.js';

/* Hue Sync for PC style screen sync (see screen-sync/smooth-sync.js and huesync-model.js):
 * capture one downscaled frame ~16x/s, colour per lamp = trimean of the official screen zone,
 * eased in CIELAB with the official intensity presets, streamed at ~60 Hz in 16-bit colour. */
const CAPTURE_WIDTH = 160;          /* downscaled capture width in pixels (DownsizeCapture) */
const CAPTURE_INTERVAL_MS = 61;     /* official PollingInterval (~16 Hz); 60 Hz output glides between */
const SEND_INTERVAL_MS = 17;        /* ~60 Hz, InterpolationFPS = 60 */

export const SyncSceen =  GObject.registerClass({
    GTypeName: "SmartHomeSyncScreenStreamer",
}, class SyncSceen extends Streamer.Streamer {
    _init(ip, userName, clientKey, id, channels, displayIndex) {
        super._init(ip, userName, clientKey);
        this.name = 'sync-screen';
        this._timers = [];
        this._engine = null;
        this._barDetector = new HueModel.BlackBarDetector();
        this._legacyCapture = new FastCapture.LegacySpotCapture();
        this._capture = new FastCapture.CaptureFallback({
            name: 'Hue screen sync',
            rect: () => FastCapture.logicalMonitorRect(this._displayIndex),
            width: CAPTURE_WIDTH,
            process: (img) => HueModel.channelColors(img, this._lamps, this._barDetector.update(img)),
            legacy: (isStale) => this._legacyCapture.capture(
                this._origGeometry,
                (w, h) => this._channels.map((c) => [c['channel_id'], ...this._getPositionFromChannel(c, w, h)]),
                isStale
            ),
            onFastRestored: () => this._barDetector.reset(),   /* its history predates the fallback */
        });
        this._id = id;
        this._channels = channels;
        this.streamingFunction = this.initSyncSceen;
        this._displayIndex = displayIndex;
        this._screenGeometry = new ScreenGeometry.ScreenGeometry();
        this._darkFade = HueModel.DARK_FADE_DEFAULT;
        this._smoother = null;
    }

    /**
     * "Fade to dark" from prefs; applies immediately to a running sync.
     *
     * @method setDarkFade
     * @param {String} mode one of HueModel.DARK_FADE_MODES
     */
    setDarkFade(mode) {
        this._darkFade = mode;
        if (this._smoother) {
            this._smoother.setDarkFade(mode);
        }
    }

    async initSyncSceen() {
        if (!this._streaming) {
            return;
        }

        this._origGeometry = await this._screenGeometry.getScreenGeometry(this._displayIndex);

        if (this._engine) {
            this._engine.stop();
        }

        this._barDetector.reset();
        this._legacyCapture.reset();
        this._capture.reset();
        this._lamps = [];
        for (let i in this._channels) {
            this._lamps.push({
                id: this._channels[i]['channel_id'],
                position: this._channels[i]['position'] || {x: 0, y: 0, z: 0},
            });
        }

        this._smoother = new HueModel.LabSmoother();
        this._smoother.setDarkFade(this._darkFade);

        /* The panel slider ("Intensity") blends the official Hue Sync intensity presets; they sit
         * in the middle of the slider's icon steps (Subtle 0.125, Moderate 0.375, High 0.625,
         * Intense 0.875) and the far left is extra gradual. */
        this._engine = new SmoothSync.SmoothSyncEngine({
            now: () => GLib.get_monotonic_time() / 1000,
            timeoutAdd: (ms, cb) => GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                ms,
                () => cb() ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE
            ),
            timeoutRemove: (id) => GLib.Source.remove(id),
            capture: (isStale) => this._capture.capture(isStale),
            send: (frame) => this._sendFrame(frame),
            isActive: () => this._streaming,
            getPreset: () => HueModel.presetFromSlider(this.sliderValue),
            onError: (e) => Utils.logError(`Hue screen sync: ${e}`),
            smoother: this._smoother,
            config: {sendIntervalMs: SEND_INTERVAL_MS, captureIntervalMs: CAPTURE_INTERVAL_MS},
        });
        this._engine.start();
    }

    /**
     * Spot of the original capture method for a lamp.
     *
     * @method _getPositionFromChannel
     * @param {Object} channel entertainment channel
     * @param {Number} width of the usable picture (black borders removed)
     * @param {Number} height of the usable picture
     * @return {Array} [x, y, percentWidth, percentHeight]
     */
    _getPositionFromChannel(channel, width, height) {
        let relX = channel['position']['x'] * 2;
        let relY = channel['position']['z'] * -2;

        let percentWidth = 0.02;
        let percentHeight = 0.02;

        if (Math.abs(relX) > Math.abs(relY)) { percentHeight = 0.05; }
        if (Math.abs(relX) < Math.abs(relY)) { percentWidth = 0.05; }

        if (relX > 1) { relX = 1; }
        if (relX < -1) { relX = -1; }

        if (relY > 1) { relY = 1; }
        if (relY < -1) { relY = -1; }

        let widthMiddle = Math.round(width / 2);
        let heightMiddle = Math.round(height / 2);

        let x = Math.round(widthMiddle  + widthMiddle * relX);
        let y = Math.round(heightMiddle  + heightMiddle * relY);

        return [x - 1, y - 1, percentWidth, percentHeight];
    }

    /**
     * Send one (already smoothed) frame to the bridge.
     *
     * @method _sendFrame
     * @param {Array} frame [[channel, r, g, b], ...]
     */
    _sendFrame(frame) {
        let msg = this.createLightMsgHeader();
        msg = msg.concat(this.string2Hex(this._id));

        /* full 16-bit colour (the stock message repeats one 8-bit value twice): at low
         * brightness 8 bits leave only a few dozen levels and fades visibly step */
        const k = this.brightness * 257;
        const u16 = (v) => Math.min(65535, Math.max(0, Math.round(v * k)));
        for (const [c, r, g, b] of frame) {
            const R = u16(r), G = u16(g), B = u16(b);
            msg.push(c, R >> 8, R & 0xFF, G >> 8, G & 0xFF, B >> 8, B & 0xFF);
        }

        this.dtls.sendEncrypted(msg);
    }

    destroy() {
        if (this._engine) {
            this._engine.stop();
            this._engine = null;
        }

        if (this._screenGeometry) {
            this._screenGeometry.destroy();
            this._screenGeometry = null;
        }

        super.destroy();
    }

    /**
     * Remove timers created by GLib.timeout_add
     * 
     * @method clearTimers
     */
    clearTimers() {
        if (this._engine) {
            this._engine.stop();
        }

        for (let t of this._timers) {
            if (t) {
                GLib.Source.remove(t);
            }
        }

        this._timers = [];
    }
});
