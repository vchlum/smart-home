// Fake Hue bridge (philipshue-bridge/api.js). Answers arrive asynchronously like the real one, and
// the area's "status" follows the stream, so a refresh of the entertainment data while streaming
// reports 'active' just like the real bridge does.
export const bridges = [];

export const AREA_ID = 'area-1';
export const LIGHT_ID = 'light-1';

export class PhilipsHueBridge {
    constructor({ip, username, clientkey}) {
        this.ip = ip;
        this._sig = new Map();
        this._n = 1;
        this.data = [];
        this.areaStatus = 'inactive';
        this.eventStream = false;
        this.calls = [];                /* every request the plugin made */
        this.ignoredLights = [];        /* light commands sent while the area was still streaming */
        this.latency = 50;
        this.reachable = true;          /* answers detached requests (shutdown, disable) */
        this.lights = [{id: LIGHT_ID, on: {on: true}, dimming: {brightness: 80}, color: {xy: {x: 0.3, y: 0.3}}}];
        bridges.push(this);
    }

    /* --- signals --- */
    connect(name, cb) {
        const id = this._n++;
        this._sig.set(id, [name, cb]);
        return id;
    }
    disconnect(id) { this._sig.delete(id); }
    emit(name) {
        for (const [n, cb] of [...this._sig.values()]) {
            if (n === name) {
                cb();
            }
        }
    }
    _later(fn) {
        globalThis.__clock.add(this.latency, () => { fn(); return false; });
    }

    /* --- what the plugin calls --- */
    setConnectionTimeout() {}
    clear() {}
    /** like the real bridge: light commands are ignored while the area streams */
    setLight(id, body, change = true, detached = false) {
        this.calls.push(['setLight', id, body, detached]);
        if (this.areaStatus === 'active') {
            this.ignoredLights.push(id);
        }
    }

    /** answered later like setLight(), resolves to whether the bridge answered OK */
    setLightDetached(id, body) {
        this.setLight(id, body, false, true);
        return new Promise((resolve) => this._later(() => resolve(this.reachable)));
    }

    keepEventStreamRequest() {
        this.calls.push(['keepEventStream']);
        this.eventStream = true;
    }
    stopEventStreamRequest() {
        this.calls.push(['stopEventStream']);
        this.eventStream = false;
    }
    restartEventStreamRequest() {
        this.stopEventStreamRequest();
        this.keepEventStreamRequest();
    }

    _entertainmentConfig() {
        return [{
            type: 'entertainment_configuration',
            id: AREA_ID,
            status: this.areaStatus,
            metadata: {name: 'TV area'},
            channels: [{channel_id: 0, position: {x: -1, y: 1, z: 0}}],
            light_services: [{rid: LIGHT_ID, rtype: 'light'}],
        }];
    }

    getEntertainment() {
        this.calls.push(['getEntertainment']);
        this._later(() => {
            this.data = {data: this._entertainmentConfig()};
            this.emit('entertainment-data');
        });
    }

    getLights() {
        this.calls.push(['getLights']);
        this._later(() => {
            this.data = {data: this.lights};
            this.emit('lights-snapshot');
        });
    }

    enableStream(id) {
        this.calls.push(['enableStream', id]);
        this._later(() => {
            this.areaStatus = 'active';
            this.data = [{data: [{id: 'ok'}]}];
            this.emit('stream-enabled');
            /* the bridge tells over the event stream that the area is ready for the DTLS client */
            if (this.eventStream) {
                this._later(() => {
                    this.data = [{data: [{id, active_streamer: {rid: 'x'}}]}];
                    this.emit('event-stream-data');
                });
            }
        });
    }

    /** nothing is parsed or emitted, resolves to whether the bridge answered OK */
    disableStreamDetached(id) {
        this.calls.push(['disableStreamDetached', id]);
        return new Promise((resolve) => this._later(() => {
            if (this.reachable) {
                this.areaStatus = 'inactive';
            }
            resolve(this.reachable);
        }));
    }

    disableStream(id) {
        this.calls.push(['disableStream', id]);
        this._later(() => {
            this.areaStatus = 'inactive';
            this.data = [{data: [{id: 'ok'}]}];
            this.emit('stream-disabled');
        });
    }
}
