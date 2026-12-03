'use strict';

/**
 * extension smart-home
 * JavaScript screen sync: remember the lights before a sync and put them back afterwards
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

/**
 * When the screen sync ends, the Hue Bridge leaves every lamp at its last streamed colour. For
 * "Sync only while media plays" the lights should go back to how they were, so: take a snapshot
 * of the area's lights (CLIP v2 light resources) before the stream starts, and put it back after
 * it stopped (the bridge ignores normal light commands while it streams).
 *
 * Pure functions, no GLib: they only turn bridge data into snapshots and requests.
 */
export const RESTORE_FADE_MS = 800;

/**
 * @method snapshotLights
 * @param {Array} lights the "data" array of GET /resource/light
 * @param {Array} ids light resource ids to remember (the area's light_services)
 * @return {Array} [{id, on, brightness?, mirek?, xy?, gradient?}]
 */
export function snapshotLights(lights, ids) {
    const out = [];
    for (const l of lights ?? []) {
        if (!ids.includes(l['id'])) {
            continue;
        }
        const s = {id: l['id'], on: l['on']?.['on'] ?? true};
        if (l['dimming']?.['brightness'] !== undefined) {
            s.brightness = l['dimming']['brightness'];
        }
        const points = l['gradient']?.['points'];
        const ct = l['color_temperature'];
        if (points && points.length > 0) {
            s.gradient = points;
        } else if (ct && ct['mirek_valid'] && ct['mirek'] !== null && ct['mirek'] !== undefined) {
            s.mirek = ct['mirek'];
        } else if (l['color']?.['xy']) {
            s.xy = l['color']['xy'];
        }
        out.push(s);
    }
    return out;
}

/**
 * @method restoreBody
 * @param {Object} snap one entry of snapshotLights()
 * @param {Number} fadeMs fade time
 * @return {Object} body of PUT /resource/light/<id>
 */
export function restoreBody(snap, fadeMs = RESTORE_FADE_MS) {
    const body = {on: {on: snap.on}, dynamics: {duration: fadeMs}};
    if (!snap.on) {
        return body;            /* it was off: switch it off, nothing else to restore */
    }
    if (snap.brightness !== undefined) {
        body.dimming = {brightness: snap.brightness};
    }
    if (snap.gradient) {
        body.gradient = {points: snap.gradient};
    } else if (snap.mirek !== undefined) {
        body.color_temperature = {mirek: snap.mirek};
    } else if (snap.xy) {
        body.color = {xy: snap.xy};
    }
    return body;
}
