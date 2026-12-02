'use strict';

/**
 * extension smart-home
 * JavaScript screen sync: Nanoleaf panel colour model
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

/*
 * Maps the Nanoleaf panel layout onto the screen and picks a colour for every panel from one
 * downscaled frame, the same way the Philips Hue screen sync does for its lamps (trimean of a
 * screen zone, black bars removed). Smoothing is the shared LabSmoother.
 *
 * Plain JavaScript without gi:// imports.
 */

import * as HueModel from './huesync-model.js';

/* Nanoleaf general settings (prefs):
 *   'intensity'   - 0..1, same scale as the Philips Hue panel slider (presetFromSlider():
 *                   Subtle 0.125, Moderate 0.375, High 0.625, Intense 0.875)
 *   'mirror-rate' - frames sent to the panels per second */
export const INTENSITY_DEFAULT = 0.375;     /* Moderate, the Hue Sync default */
export const MIRROR_RATES_HZ = [10, 20, 30];    /* index order = prefs combo order */
export const MIRROR_RATE_DEFAULT = 10;

export function intensityFromSetting(value) {
    const v = Number(value);
    return value !== undefined && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : INTENSITY_DEFAULT;
}

export function mirrorRateFromSetting(value) {
    const v = Number(value);
    return MIRROR_RATES_HZ.includes(v) ? v : MIRROR_RATE_DEFAULT;
}

/* zone around a panel: half of the distance to its nearest neighbour, within these limits
 * (fractions of the screen) */
const ZONE_MIN = 0.05;
const ZONE_MAX = 0.25;
const MAX_SAMPLES = HueModel.OFFICIAL.trimeanMaxSamples;

/**
 * Panel positions on the screen.
 *
 * The layout is rotated by its globalOrientation and stretched over the screen (0..1, y down).
 * A layout without width or height (one panel, a straight line) is centred on that axis.
 *
 * @param {Object} panelLayout device allData['panelLayout']
 * @return {Array} [{id, x, y, rect: [x0, x1, y0, y1]}, ...] all 0..1
 */
export function panelZones(panelLayout) {
    const orientation = Math.PI * ((Number(panelLayout?.['globalOrientation']?.['value']) || 0) / 180);
    const cos = Math.cos(orientation), sin = Math.sin(orientation);
    const positions = panelLayout?.['layout']?.['positionData'] ?? [];

    /* rotate clockwise by orientation */
    const rotated = positions.map((p) => ({
        id: p['panelId'],
        x: Math.round(p['x'] * cos + p['y'] * sin),
        y: Math.round(-p['x'] * sin + p['y'] * cos),
    }));

    if (rotated.length === 0) {
        return [];
    }

    const xs = rotated.map((p) => p.x), ys = rotated.map((p) => p.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const width = maxX - minX, height = maxY - minY;

    const zones = rotated.map((p) => ({
        id: p.id,
        x: width > 0 ? (p.x - minX) / width : 0.5,
        y: height > 0 ? 1 - (p.y - minY) / height : 0.5,   /* layout y points up */
    }));

    for (const z of zones) {
        let nearest = Infinity;
        for (const o of zones) {
            if (o !== z) {
                const d = Math.hypot(o.x - z.x, o.y - z.y);
                if (d > 0) {
                    nearest = Math.min(nearest, d);
                }
            }
        }
        /* a lone panel follows the whole screen */
        const half = nearest === Infinity ? 0.5 : Math.min(ZONE_MAX, Math.max(ZONE_MIN, nearest / 2));
        z.rect = [
            Math.max(0, z.x - half), Math.min(1, z.x + half),
            Math.max(0, z.y - half), Math.min(1, z.y + half),
        ];
    }

    return zones;
}

/**
 * Colours for every panel from one downscaled frame.
 *
 * @param {Object} img pixel buffer {pixels, width, height, rowstride, nChannels}
 * @param {Array} zones from panelZones()
 * @param {Array} content [x0, x1, y0, y1] usable picture in pixels (black bars removed)
 * @return {Array} [[panelId, [r, g, b]], ...]
 */
export function panelColors(img, zones, content) {
    const cw = content[1] - content[0], ch = content[3] - content[2];
    const perZone = Math.max(200, Math.floor(MAX_SAMPLES / Math.max(1, zones.length)));
    return zones.map((z) => {
        const r = z.rect;
        const rect = [content[0] + r[0] * cw, content[0] + r[1] * cw, content[2] + r[2] * ch, content[2] + r[3] * ch];
        return [z.id, HueModel.trimeanRGB(img, rect, perZone)];
    });
}

/**
 * Spots of the original capture method (2 % of the screen around every panel).
 *
 * @param {Array} zones from panelZones()
 * @param {Number} width of the usable picture
 * @param {Number} height of the usable picture
 * @return {Array} [[panelId, x, y, percentWidth, percentHeight], ...]
 */
export function panelSpots(zones, width, height) {
    return zones.map((z) => [z.id, Math.round(z.x * width), Math.round(z.y * height), 0.02, 0.02]);
}
