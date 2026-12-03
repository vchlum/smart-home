// The three streamers (screen, music, cursor) as a recording fake; the DTLS side is not simulated.
import {GObject} from './gi.mjs';

export const instances = [];

class FakeStreamer extends GObject.Object {
    constructor(ip, user, key, areaId, channels, param) {
        super();
        this.name = 'sync-screen';
        this.areaId = areaId;
        this.connected = false;
        this.destroyed = false;
        instances.push(this);
    }
    setDarkFade() {}
    setBlackBars() {}
    setParameters() {}
    connectStream() { this.connected = true; }
    destroy() { this.destroyed = true; }
    /** the bridge never completed the DTLS handshake */
    failHandshake() { this.emit('stream-failed'); }
}

export class SyncSceen extends FakeStreamer {}
export class SyncMusic extends FakeStreamer { constructor(...a) { super(...a); this.name = 'sync-music'; } }
export class TrackCursor extends FakeStreamer { constructor(...a) { super(...a); this.name = 'sync-cursor'; } }
