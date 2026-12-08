'use strict';

/**
 * extension smart-home
 * JavaScript screen sync: downscaled capture (shared by Philips Hue and Nanoleaf)
 *
 * @author Dhiego
 * @copyright Copyright 2026, Dhiego.
 */

/**
 * @license
 * The MIT License (MIT)
 *
 * Copyright (c) 2026 Dhiego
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

/*
 * Instead of painting the whole desktop at full resolution and PNG-encoding one readback per
 * lamp, paint ONE monitor straight into a small texture on the GPU with
 * Clutter.Stage.paint_to_content(rect, scale, ...) and read that back once.
 * Shell.Screenshot.composite_to_stream is promisified by GNOME Shell itself.
 */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Utils from '../utils.js';

const ShellVersion = parseFloat(Config.PACKAGE_VERSION);

export const FAST_CAPTURE_MAX_FAILURES = 3;
export const FAST_CAPTURE_RETRY_US = 30 * 1000000; /* while on the original method, retry the fast one */

/**
 * @param {Object} rect {x, y, width, height} of the monitor in stage (logical) coordinates
 * @param {Number} targetWidth width of the captured image in pixels (e.g. 160)
 * @param {Gio.MemoryOutputStream} stream reusable stream (composite_to_stream writes a PNG into it)
 * @return {Object} {pixels, width, height, rowstride, nChannels}
 */
export async function captureDownscaled(rect, targetWidth, stream) {
    if (! (rect.width > 0 && rect.height > 0)) {
        throw new Error(`invalid capture area ${rect.width}x${rect.height}`);
    }

    const scale = Math.min(1, targetWidth / rect.width);
    const area = new Mtk.Rectangle({x: rect.x, y: rect.y, width: rect.width, height: rect.height});

    /* GNOME 50 added a color_state argument (null = the stage's own) */
    const content = ShellVersion >= 50
        ? global.stage.paint_to_content(area, scale, null, Clutter.PaintFlag.NO_CURSORS)
        : global.stage.paint_to_content(area, scale, Clutter.PaintFlag.NO_CURSORS);
    const texture = content.get_texture();

    stream.seek(0, GLib.SeekType.SET, null);
    stream.truncate(0, null);

    const pixbuf = await Shell.Screenshot.composite_to_stream(
        texture, 0, 0, -1, -1, 1, null, 0, 0, 1, stream);

    return {
        pixels: pixbuf.get_pixels(),
        width: pixbuf.get_width(),
        height: pixbuf.get_height(),
        rowstride: pixbuf.get_rowstride(),
        nChannels: pixbuf.get_n_channels(),
    };
}

/**
 * Area to capture for the fast path, in stage (logical) coordinates as
 * Clutter.Stage.paint_to_content expects. ScreenGeometry.getScreenGeometry() returns physical
 * pixels (multiplied by the monitor scale) for the legacy full-stage texture, so it can't be
 * used here on HiDPI / fractionally scaled setups. Call it on every capture so monitor changes
 * apply.
 *
 * @param {Number} index gnome-shell monitor index; undefined / null = the whole stage
 * @return {Object} {x, y, width, height}
 */
export function logicalMonitorRect(index) {
    const display = global.display;

    if (index === undefined || index === null) {
        return {x: 0, y: 0, width: global.stage.width, height: global.stage.height};
    }

    if (index < 0 || index >= display.get_n_monitors()) {
        throw new Error(`monitor ${index} not found`);
    }

    const rect = display.get_monitor_geometry(index);
    return {x: rect.x, y: rect.y, width: rect.width, height: rect.height};
}

/**
 * The fast downscaled capture with a fallback to the original (per-spot) method if it keeps
 * failing (e.g. a future GNOME Shell changes Clutter.Stage.paint_to_content again). The
 * fallback is not permanent: a short glitch (screen lock, monitor reconfiguration) can also fail
 * a few captures in a row, so the fast path is retried every FAST_CAPTURE_RETRY_US and used
 * again once it works.
 *
 * Each capture gets its own stream: the engine's watchdog may start a new capture while a hung
 * one is still pending, and both would otherwise write into the same stream. A capture that has
 * gone stale (isStale()) leaves the failure counter alone and does not call process().
 *
 * options:
 *   name               prefix of log messages
 *   rect()             logical area to capture, e.g. logicalMonitorRect(index)
 *   width              downscaled capture width in pixels
 *   process(img)       colours from the downscaled frame
 *   legacy(isStale)    async, colours with the original method
 *   onFastRestored()   optional, the fast path works again after a fallback
 */
export class CaptureFallback {
    constructor(options) {
        this._o = options;
        this.reset();
    }

    reset() {
        this._failures = 0;
        this._useLegacy = false;
        this._legacySince = 0;
    }

    /**
     * @param {Function} isStale true once the engine has discarded this capture
     * @return {Array} whatever process() / legacy() return
     */
    async capture(isStale = () => false) {
        const nowUs = GLib.get_monotonic_time();
        const retryFast = this._useLegacy && nowUs - this._legacySince >= FAST_CAPTURE_RETRY_US;

        if (! this._useLegacy || retryFast) {
            const stream = Gio.MemoryOutputStream.new_resizable();
            try {
                const img = await captureDownscaled(this._o.rect(), this._o.width, stream);
                if (isStale()) {
                    return [];
                }
                if (this._useLegacy) {
                    this._useLegacy = false;
                    this._legacySince = 0;
                    this._o.onFastRestored?.();
                    Utils.logDebug(`${this._o.name}: fast capture works again`);
                }
                this._failures = 0;
                return this._o.process(img);
            } catch (e) {
                if (isStale()) {
                    throw e;
                }
                if (this._useLegacy) {
                    /* retry failed: stay on the original method for another period */
                    this._legacySince = nowUs;
                } else {
                    this._failures++;
                    if (this._failures < FAST_CAPTURE_MAX_FAILURES) {
                        throw e;
                    }
                    this._useLegacy = true;
                    this._legacySince = nowUs;
                    Utils.logError(`${this._o.name}: fast capture failing (${e}), using the original method for now`);
                }
            } finally {
                stream.close(null);
            }
        }

        return this._o.legacy(isStale);
    }
}

/**
 * Original method: grab the whole stage at full resolution and average a small spot per light.
 * Black borders are re-detected about once a second.
 */
export class LegacySpotCapture {
    constructor() {
        this._shooter = new Shell.Screenshot();
        this.reset();
    }

    reset() {
        this._lastBorderCheck = 0;
        this._geometry = null;
    }

    /**
     * @param {Array} original [x, y, width, height] of the screen in physical pixels
     *                         (ScreenGeometry.getScreenGeometry())
     * @param {Function} spotsFor (width, height) of the usable picture -> [[id, x, y, percentWidth,
     *                            percentHeight], ...] with x, y relative to that picture
     * @param {Function} isStale true once the engine has discarded this capture
     * @return {Array} [[id, [r, g, b]], ...]
     */
    async capture(original, spotsFor, isStale = () => false) {
        const stream = Gio.MemoryOutputStream.new_resizable();

        try {
            const [content] = await this._shooter.screenshot_stage_to_content();
            if (isStale()) {
                return [];
            }
            const texture = content.get_texture();
            const cursor = {texture: null, x: 0, y: 0, scale: 1};
            const scale = 1;

            const nowUs = GLib.get_monotonic_time();
            if (! this._geometry || nowUs - this._lastBorderCheck > 1000000) {
                this._lastBorderCheck = nowUs;
                this._geometry = await Utils.detectBlackBorders(
                    Shell.Screenshot,
                    stream,
                    texture,
                    scale,
                    cursor,
                    original[0], original[1], original[2], original[3]
                );
            }

            const [gx, gy, gw, gh] = this._geometry;
            const colors = [];

            for (const [id, reqX, reqY, percentWidth, percentHeight] of spotsFor(gw, gh)) {
                const [x, y, w, h] = Utils.getRectangleFromXY(
                    reqX, reqY, percentWidth, percentHeight, gw, gh
                );

                const color = await Utils.getRectangleColorFromScreenshot(
                    Shell.Screenshot,
                    stream,
                    texture,
                    scale,
                    cursor,
                    x, y, w, h,
                    gx, gy
                );

                colors.push([id, color]);
            }

            return colors;
        } finally {
            stream.close(null);
        }
    }
}
