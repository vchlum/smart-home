'use strict';

/**
 * extension smart-home
 * JavaScript screen sync: when to sync while "Sync only while media plays" is on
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
 * Debounces the playing state: active after playing for startDelayMs,
 * inactive after not playing for stopDelayMs. No GLib, testable.
 */
export const MEDIA_START_DELAY_MS = 1500;
export const MEDIA_STOP_DELAY_MS = 8000;

export class MediaGate {
    constructor(startDelayMs = MEDIA_START_DELAY_MS, stopDelayMs = MEDIA_STOP_DELAY_MS) {
        this._startDelay = startDelayMs;
        this._stopDelay = stopDelayMs;
        this.reset(false);
    }

    /**
     * Sets the state without delays.
     *
     * @method reset
     * @param {Boolean} playing media playing now
     * @param {Number} now time in ms
     */
    reset(playing, now = 0) {
        this._raw = playing;
        this._since = now;
        this._active = playing;
    }

    /** @return {Boolean} whether the sync should be active */
    get active() {
        return this._active;
    }

    /**
     * @method update
     * @param {Boolean} playing a media player is playing now
     * @param {Number} now time in ms (monotonic)
     * @return {Boolean} whether the sync should be active now
     */
    update(playing, now) {
        if (playing !== this._raw) {
            this._raw = playing;
            this._since = now;
        }
        if (this._raw && ! this._active && now - this._since >= this._startDelay) {
            this._active = true;
        } else if (! this._raw && this._active && now - this._since >= this._stopDelay) {
            this._active = false;
        }
        return this._active;
    }

    /**
     * @method wait
     * @return {Number} ms until update() could change its answer (given nothing changes), or -1
     */
    wait(now) {
        if (this._raw === this._active) {
            return -1;
        }
        const delay = this._raw ? this._startDelay : this._stopDelay;
        return Math.max(0, this._since + delay - now);
    }
}
