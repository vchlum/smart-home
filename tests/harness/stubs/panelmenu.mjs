// Minimal SmartHomePanelMenu base: what philipshue-desktopsync/plugin.js needs from it
export class SmartHomePanelMenu {
    constructor(...args) {
        this._init(...args);
    }
    _init(id, pluginName, metadata, mainDir, settings) {
        this._pluginSettings = settings;
        this._misc = {};
        this.dataReadyCount = 0;
    }
    _(s) { return s; }
    readSettingsMiscellaneous() { return this._misc; }
    writeSettingsMiscellaneous(d) { this._misc = d; }
    dataReady() { this.dataReadyCount++; }
    connectionClosed() {}
    rediscoverDeviceIp() {}
    /* same as the real _runDiscovery()/_cancelDiscovery() */
    _runDiscovery(discovery, callback) {
        this._cancelDiscovery();
        this._discovery = discovery;
        this._discoverySignal = discovery.connect('discoverFinished', () => {
            discovery.disconnect(this._discoverySignal);
            this._discovery = null;
            this._discoverySignal = null;
            callback(discovery);
        });
        discovery.discover();
    }
    _cancelDiscovery() {
        if (! this._discovery) {
            return;
        }
        this._discovery.disconnect(this._discoverySignal);
        this._discovery.cancel();
        this._discovery = null;
        this._discoverySignal = null;
    }
    cancelPendingRebuild() {}
    destroy() { this._cancelDiscovery(); }
}
