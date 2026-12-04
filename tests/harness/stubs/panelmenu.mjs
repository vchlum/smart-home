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
    cancelPendingRebuild() {}
    destroy() {}
}
