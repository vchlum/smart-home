// Fake GLib clock: tests advance time explicitly, nothing waits in real time.
export class FakeClock {
    constructor() {
        this._now = 0;
        this._id = 1;
        this._timers = new Map();   /* id -> {at, fn, ms} */
    }
    now() { return this._now; }
    add(ms, fn) {
        const id = this._id++;
        this._timers.set(id, {at: this._now + ms, fn, ms});
        return id;
    }
    remove(id) { return this._timers.delete(id); }
    /** advance time, running timers (and the ones they add) in order */
    async advance(ms) {
        const end = this._now + ms;
        for (;;) {
            let next = null;
            for (const [id, t] of this._timers) {
                if (t.at <= end && (!next || t.at < next.t.at)) {
                    next = {id, t};
                }
            }
            if (!next) {
                break;
            }
            this._now = Math.max(this._now, next.t.at);
            this._timers.delete(next.id);
            if (next.t.fn()) {
                this._timers.set(next.id, {...next.t, at: this._now + next.t.ms});
            }
            await Promise.resolve();    /* let awaiting code (async _armMedia) continue */
        }
        this._now = end;
        await Promise.resolve();
    }
}
