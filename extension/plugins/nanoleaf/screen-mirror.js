'use strict';

/**
 * extension smart-home
 * JavaScript Nanoleaf screen mirror.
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
import * as ScreenGeometry from '../../screen-geometry.js';
import * as SmoothSync from '../../screen-sync/smooth-sync.js';
import * as HueModel from '../../screen-sync/huesync-model.js';
import * as FastCapture from '../../screen-sync/fast-capture.js';
import * as NanoleafModel from '../../screen-sync/nanoleaf-model.js';

/* Same engine as the Philips Hue screen sync: one downscaled frame ~16x/s, colour per panel =
 * trimean of its screen zone (black bars removed), eased in CIELAB ("Intensity" and "Fade to
 * dark" from prefs). The panels get a frame at the "Refresh rate" from prefs and fade to it over
 * TRANS_TIME themselves, so they glide between the frames. */
const CAPTURE_WIDTH = 160;
const CAPTURE_INTERVAL_MS = 61;
/* in 100 ms, the shortest panel fade: at 10 Hz it ends as the next frame arrives, at higher
 * rates every frame retargets a fade still in progress */
const TRANS_TIME = 1;

function sendIntervalMs(rateHz) {
    return Math.round(1000 / rateHz);
}

export const ScreenMirror =  GObject.registerClass({
    GTypeName: "SmartHomeScreenMirror",
    Signals: {
        'event': {
            param_types: [GObject.TYPE_STRING]  /* device id; data in subs[id]['event-data'] */
        },
    }
}, class ScreenMirror extends GObject.Object {
    _init() {
        super._init();
        this._screenGeometry = new ScreenGeometry.ScreenGeometry();
        this._screenGeometrySignal = this._screenGeometry.connect(
            'changed',
            () => this._recalculateAll().catch(
                e => Utils.logError(`Nanoleaf screen mirror: monitor change failed: ${e}`)
            )
        );
        this.subs = {};
        this._darkFade = HueModel.DARK_FADE_DEFAULT;
        this._preset = HueModel.presetFromSlider(NanoleafModel.INTENSITY_DEFAULT);
        this._rate = NanoleafModel.MIRROR_RATE_DEFAULT;
    }

    /**
     * Monitors changed (resolution, scale, layout...): the fast capture reads the logical
     * monitor area on every capture, only the physical area of the original method is cached.
     *
     * @method _recalculateAll
     * @private
     */
    async _recalculateAll() {
        for (const id of Object.keys(this.subs)) {
            /* cleared meanwhile */
            if (!this._screenGeometry) {
                return;
            }

            const sub = this.subs[id];
            const geometry = await this._screenGeometry.getScreenGeometry(sub['data']['display']);

            /* unsubscribed or resubscribed meanwhile */
            if (this.subs[id] !== sub) {
                continue;
            }

            sub['geometry-original'] = geometry;
            sub['legacy'].reset();
            sub['bars'].reset();
        }
    }

    /**
     * "Fade to dark" from prefs (Nanoleaf general settings); applies immediately to every
     * running mirror.
     *
     * @method setDarkFade
     * @param {String} mode one of HueModel.DARK_FADE_MODES
     */
    setDarkFade(mode) {
        this._darkFade = mode;
        for (const id in this.subs) {
            this.subs[id]['smoother'].setDarkFade(mode);
        }
    }

    /**
     * "Intensity" from prefs; applies immediately (read on every frame).
     *
     * @method setIntensity
     * @param {Number} value 0..1, see HueModel.presetFromSlider()
     */
    setIntensity(value) {
        this._preset = HueModel.presetFromSlider(value);
    }

    /**
     * "Refresh rate" from prefs; running mirrors restart with it.
     *
     * @method setRate
     * @param {Number} rateHz one of NanoleafModel.MIRROR_RATES_HZ
     */
    setRate(rateHz) {
        this._rate = rateHz;
        for (const id in this.subs) {
            this.subs[id]['engine'].setSendInterval(sendIntervalMs(rateHz));
        }
    }

    /**
     * Start mirroring the screen to a device (restarts it if already running).
     *
     * @method subscribe
     * @param {String} id device id
     * @param {Object} data {panelLayout, display}
     */
    async subscribe(id, data) {
        this.unsubscribe(id);

        const token = {};
        this._pending = this._pending ?? {};
        this._pending[id] = token;

        const geometry = await this._screenGeometry.getScreenGeometry(data['display']);

        /* unsubscribed, resubscribed or destroyed meanwhile */
        if (this._pending?.[id] !== token || !this._screenGeometry) {
            return;
        }
        delete(this._pending[id]);

        const sub = {
            'data': data,
            'geometry-original': geometry,
            'zones': NanoleafModel.panelZones(data['panelLayout']),
            'bars': new HueModel.BlackBarDetector(),
            'legacy': new FastCapture.LegacySpotCapture(),
            'smoother': new HueModel.LabSmoother(),
            'event-data': null,
        };
        sub['smoother'].setDarkFade(this._darkFade);

        sub['capture'] = new FastCapture.CaptureFallback({
            name: 'Nanoleaf screen mirror',
            rect: () => FastCapture.logicalMonitorRect(data['display']),
            width: CAPTURE_WIDTH,
            process: (img) => NanoleafModel.panelColors(img, sub['zones'], sub['bars'].update(img)),
            legacy: (isStale) => sub['legacy'].capture(
                sub['geometry-original'],
                (w, h) => NanoleafModel.panelSpots(sub['zones'], w, h),
                isStale
            ),
            onFastRestored: () => sub['bars'].reset(),   /* its history predates the fallback */
        });

        sub['engine'] = new SmoothSync.SmoothSyncEngine({
            now: () => GLib.get_monotonic_time() / 1000,
            timeoutAdd: (ms, cb) => GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                ms,
                () => cb() ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE
            ),
            timeoutRemove: (source) => GLib.Source.remove(source),
            capture: (isStale) => sub['capture'].capture(isStale),
            send: (frame) => this._sendFrame(id, sub, frame),
            isActive: () => this.subs[id] === sub,
            getPreset: () => this._preset,
            onError: (e) => Utils.logError(`Nanoleaf screen mirror failed: ${e}`),
            smoother: sub['smoother'],
            config: {sendIntervalMs: sendIntervalMs(this._rate), captureIntervalMs: CAPTURE_INTERVAL_MS},
        });

        this.subs[id] = sub;
        sub['engine'].start();
    }

    unsubscribe(id) {
        if (this._pending) {
            delete(this._pending[id]);
        }

        const sub = this.subs[id];
        if (!sub) {
            return;
        }

        delete(this.subs[id]);
        sub['engine'].stop();
    }

    /**
     * One smoothed frame -> Nanoleaf external control data.
     *
     * @method _sendFrame
     * @private
     * @param {String} id device id
     * @param {Object} sub subscription
     * @param {Array} frame [[panelId, r, g, b], ...] 0..255 (fractional)
     */
    _sendFrame(id, sub, frame) {
        const u8 = (v) => Math.min(255, Math.max(0, Math.round(v)));

        sub['event-data'] = frame.map(([panelId, r, g, b]) => ({
            "panelId": panelId,
            "r": u8(r),
            "g": u8(g),
            "b": u8(b),
            "w": 255,
            "transTime": TRANS_TIME
        }));

        this.emit('event', id);
    }

    destroy() {
        for (const id of Object.keys(this.subs)) {
            this.unsubscribe(id);
        }
        this._pending = {};

        if (this._screenGeometry) {
            this._screenGeometry.disconnect(this._screenGeometrySignal);
            this._screenGeometry.destroy();
            this._screenGeometry = null;
        }
    }
});
