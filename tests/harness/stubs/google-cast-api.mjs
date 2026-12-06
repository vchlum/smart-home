// Fake plugins/google-cast/api.js: a cast device whose state the test sets, recording the commands
export const devices = [];

export class CastDevice {
    constructor({id, ip, port}) {
        Object.assign(this, {id, ip, port});
        this.receiver = {volume: 0, muted: false, fixedVolume: false, app: null};
        this.media = null;
        this.groupMembers = [];
        this.ready = false;
        this.connected = false;
        this.commands = [];
        this.cleared = false;
        this._handlers = new Map();
        this._nextHandler = 1;
        devices.push(this);
    }
    connect(signal, fn) { const h = this._nextHandler++; this._handlers.set(h, [signal, fn]); return h; }
    disconnect(h) { this._handlers.delete(h); }
    emit(signal) { for (const [s, fn] of [...this._handlers.values()]) { if (s === signal) fn(this); } }
    setConnectionTimeout(v) { this.timeout = v; }
    isConnected() { return this.connected; }
    isReady() { return this.ready; }
    connectDevice() { this.commands.push('connect'); }
    requestStatus() { this.commands.push('status'); }
    reconnect() { this.commands.push('reconnect'); }
    play() { this.commands.push('play'); }
    pause() { this.commands.push('pause'); }
    playPause() { this.commands.push('play-pause'); }
    next() { this.commands.push('next'); }
    previous() { this.commands.push('previous'); }
    seek(p) { this.commands.push(`seek:${p}`); return !! this.media; }
    setVolume(v) { this.commands.push(`volume:${v}`); }
    setMuted(m) { this.commands.push(`muted:${m}`); }
    clear() { this.cleared = true; }

    /* test helper: the device reports a status */
    report(receiver, media = null) {
        this.connected = this.ready = true;
        this.receiver = {...this.receiver, ...receiver};
        this.media = media;
        this.emit('status');
    }

    /* test helper: the connection drops */
    drop() {
        this.connected = this.ready = false;
        this.media = null;
        this.emit('connection-problem');
    }
}

export const discoveries = [];

export class DiscoveryGoogleCast {
    constructor() {
        this.discoveredDevices = {};
        this.handlers = new Map();
        this.running = false;
        this.cancelled = false;
        discoveries.push(this);
    }
    connect(signal, fn) { const h = this.handlers.size + 1; this.handlers.set(h, fn); return h; }
    disconnect(h) { this.handlers.delete(h); }
    discover() { this.running = true; }
    cancel() { this.running = false; this.cancelled = true; }

    /* test helper: the discovery finished */
    finish(devices) {
        this.running = false;
        this.discoveredDevices = devices;
        for (const fn of [...this.handlers.values()]) { fn(this); }
    }
}
