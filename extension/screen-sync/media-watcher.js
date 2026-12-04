'use strict';

/**
 * extension smart-home
 * media playback detection (MPRIS) for "Sync only while media plays"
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
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {MediaGate} from './media-gate.js';
import * as Utils from '../utils.js';

/* The GNOME volume library (what the system menu uses); optional: without it only MPRIS counts */
let Gvc = null;
try {
    Gvc = (await import('gi://Gvc')).default;
} catch (e) {
    Gvc = null;
}

const AUDIO_POLL_MS = 1000;

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const PROPS_IFACE = 'org.freedesktop.DBus.Properties';

/**
 * Tells whether media is playing, for "Sync only while media plays". Two signals, either one counts:
 *  - audio: any output of the sound server (PipeWire / PulseAudio) is RUNNING, i.e. some
 *    application plays sound right now: videos, games, music, web players, whatever the app.
 *    Like Android's "music or game audio is active". A silent scene keeps its stream open, so it
 *    still counts; an output goes IDLE a few seconds after the sound ends.
 *  - MPRIS: a media player on the session bus (browsers, VLC, Spotify...) reports
 *    PlaybackStatus "Playing", which also catches videos without a sound track.
 *
 * The callback gets true / false when the sync should start / stop (see MediaGate for the delays,
 * which also keep short system sounds and pauses from switching the sync).
 */
export class MediaWatcher {
    /**
     * @param {Function} onChange called with the new state, on the main loop
     */
    constructor(onChange) {
        this._onChange = onChange;
        this._gate = new MediaGate();
        this._status = new Map();       /* unique bus name -> PlaybackStatus */
        this._subs = [];
        this._timer = 0;
        this._bus = null;
        this._cancel = null;
        this._mixer = null;
        this._audioTimer = 0;
        this._mixerWaitFinish = null;   /* ends the wait in _mixerReady() */
        this._lastSignal = '';          /* last detection state that was logged */
    }

    /** a media player (MPRIS) is playing */
    get mprisPlaying() {
        for (const s of this._status.values()) {
            if (s === 'Playing') {
                return true;
            }
        }
        return false;
    }

    /** some output of the sound server plays sound right now */
    get audioPlaying() {
        if (!this._mixer || this._mixer.get_state() !== Gvc.MixerControlState.READY) {
            return false;
        }
        return this._mixer.get_sinks().some((sink) => sink.state === Gvc.MixerStreamState.RUNNING);
    }

    get playing() {
        return this.audioPlaying || this.mprisPlaying;
    }

    /** @return {Boolean} the sync should be active right now */
    get active() {
        return this._gate.active;
    }

    _now() {
        return GLib.get_monotonic_time() / 1000;
    }

    /**
     * Start watching. Resolves when the players present now are known, so active is right.
     *
     * @method start
     */
    async start() {
        if (this._bus) {
            return;
        }
        this._bus = Gio.DBus.session;
        this._cancel = new Gio.Cancellable();

        if (Gvc) {
            this._mixer = new Gvc.MixerControl({name: 'Smart Home media detection'});
            this._mixer.open();
            /* output states are polled (cheap); MPRIS changes arrive as signals */
            this._audioTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, AUDIO_POLL_MS, () => {
                this._evaluate();
                return GLib.SOURCE_CONTINUE;
            });
        }

        this._subs.push(this._bus.signal_subscribe(
            null, PROPS_IFACE, 'PropertiesChanged', MPRIS_PATH, PLAYER_IFACE, Gio.DBusSignalFlags.NONE,
            (conn, sender, path, iface, signal, params) => {
                const [, changed] = params.deepUnpack();
                const st = changed['PlaybackStatus'];
                if (st !== undefined) {
                    this._status.set(sender, st.unpack());
                    this._changed();
                }
            }
        ));

        this._subs.push(this._bus.signal_subscribe(
            'org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged', '/org/freedesktop/DBus',
            null, Gio.DBusSignalFlags.NONE,
            (conn, sender, path, iface, signal, params) => {
                const [name, oldOwner, newOwner] = params.deepUnpack();
                if (!name.startsWith(MPRIS_PREFIX)) {
                    return;
                }
                if (oldOwner) {
                    this._status.delete(oldOwner);
                    this._changed();
                }
                if (newOwner) {
                    this._track(name, newOwner);
                }
            }
        ));

        try {
            const reply = await this._call('org.freedesktop.DBus', '/org/freedesktop/DBus',
                'org.freedesktop.DBus', 'ListNames', null);
            for (const name of reply.deepUnpack()[0]) {
                if (name.startsWith(MPRIS_PREFIX)) {
                    const owner = await this._call('org.freedesktop.DBus', '/org/freedesktop/DBus',
                        'org.freedesktop.DBus', 'GetNameOwner', new GLib.Variant('(s)', [name]));
                    await this._track(name, owner.deepUnpack()[0]);
                }
            }
        } catch (e) {
            /* no session bus answer: nothing is playing as far as we can tell */
        }
        await this._mixerReady();
        if (!this._bus) {
            return;     /* destroyed meanwhile */
        }
        this._gate.reset(this.playing, this._now());
    }

    /** wait (at most 1.5 s) until the sound server connection is ready, so active is right from the start */
    _mixerReady() {
        const mixer = this._mixer;
        if (!mixer || mixer.get_state() === Gvc.MixerControlState.READY) {
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            let sig = 0;
            let timer = 0;
            /* also called by destroy(), so neither the timer nor the signal outlives the watcher */
            const finish = () => {
                if (this._mixerWaitFinish !== finish) {
                    return;
                }
                this._mixerWaitFinish = null;
                mixer.disconnect(sig);
                GLib.Source.remove(timer);
                resolve();
            };
            this._mixerWaitFinish = finish;
            sig = mixer.connect('state-changed', () => {
                if (mixer.get_state() !== Gvc.MixerControlState.CONNECTING) {
                    finish();
                }
            });
            timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                finish();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    async _track(name, owner) {
        try {
            const reply = await this._call(name, MPRIS_PATH, PROPS_IFACE, 'Get',
                new GLib.Variant('(ss)', [PLAYER_IFACE, 'PlaybackStatus']));
            this._status.set(owner, reply.deepUnpack()[0].deepUnpack());
            this._changed();
        } catch (e) {
            /* a player without the Player interface */
        }
    }

    _call(dest, path, iface, method, params) {
        return new Promise((resolve, reject) => {
            this._bus.call(dest, path, iface, method, params, null, Gio.DBusCallFlags.NONE, 2000,
                this._cancel, (bus, res) => {
                    try {
                        resolve(bus.call_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                });
        });
    }

    _changed() {
        this._evaluate();
    }

    /** apply the gate, and wake up again when its delay is over */
    _evaluate() {
        if (this._timer) {
            GLib.Source.remove(this._timer);
            this._timer = 0;
        }
        const before = this._gate.active;
        const now = this._now();
        const audio = this.audioPlaying;
        const mpris = this.mprisPlaying;
        const signal = `audio=${audio} mpris=${mpris}`;
        if (signal !== this._lastSignal) {
            this._lastSignal = signal;
            Utils.logDebug(`media watcher: ${signal} (sync ${before ? 'active' : 'waiting'})`);
        }
        const after = this._gate.update(audio || mpris, now);
        if (after !== before) {
            this._onChange(after);
        }
        const wait = this._gate.wait(now);
        if (wait >= 0) {
            this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, wait + 50, () => {
                this._timer = 0;
                this._evaluate();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    /**
     * Stop watching and release everything (timer, D-Bus subscriptions).
     *
     * @method destroy
     */
    destroy() {
        this._mixerWaitFinish?.();
        if (this._timer) {
            GLib.Source.remove(this._timer);
            this._timer = 0;
        }
        if (this._audioTimer) {
            GLib.Source.remove(this._audioTimer);
            this._audioTimer = 0;
        }
        if (this._mixer) {
            this._mixer.close();
            this._mixer = null;
        }
        if (this._cancel) {
            this._cancel.cancel();
            this._cancel = null;
        }
        if (this._bus) {
            for (const id of this._subs) {
                this._bus.signal_unsubscribe(id);
            }
        }
        this._subs = [];
        this._bus = null;
        this._status.clear();
        this._onChange = null;
    }
}
