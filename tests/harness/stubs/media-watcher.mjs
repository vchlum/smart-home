// Controllable MediaWatcher: the real one needs D-Bus and PulseAudio. It keeps the real MediaGate
// (delays), so tests set "is something playing" and advance the fake clock.
import {MediaGate} from '../../../extension/screen-sync/media-gate.js';

export const watchers = [];

export class MediaWatcher {
    constructor(onChange) {
        this._onChange = onChange;
        this._gate = new MediaGate();
        this.playing = watchers.at(-1)?.playing ?? false;     /* the media keeps playing across watchers */
        this.destroyed = false;
        watchers.push(this);
    }
    get active() { return this._gate.active; }
    async start() {
        this._gate.reset(this.playing, globalThis.__clock.now());
    }
    /** a test sets whether media plays right now */
    setPlaying(p) {
        this.playing = p;
        this.evaluate();
    }
    evaluate() {
        if (this.destroyed) {
            return;
        }
        if (this._timer) {
            globalThis.__clock.remove(this._timer);
            this._timer = 0;
        }
        const before = this._gate.active;
        const now = globalThis.__clock.now();
        const after = this._gate.update(this.playing, now);
        if (after !== before) {
            this._onChange(after);
        }
        /* like the real watcher: wake up again when the gate's delay is over */
        const wait = this._gate.wait(now);
        if (wait >= 0) {
            this._timer = globalThis.__clock.add(wait + 50, () => {
                this._timer = 0;
                this.evaluate();
                return false;
            });
        }
    }
    destroy() {
        if (this._timer) {
            globalThis.__clock.remove(this._timer);
            this._timer = 0;
        }
        this.destroyed = true;
        this._onChange = null;
    }
}
