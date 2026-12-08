'use strict';

/**
 * screen geometry detector
 * JavaScript screen geometry.
 *
 * @author Václav Chlumský
 * @copyright Copyright 2025, Václav Chlumský.
 */

/**
 * @license
 * The MIT License (MIT)
 *
 * Copyright (c) 2025 Václav Chlumský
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
import GObject from 'gi://GObject';
import * as Utils from './utils.js';

const DisplayConfigInterface = 
    `<node>
    <interface name="org.gnome.Mutter.DisplayConfig">
        <property name="ApplyMonitorsConfigAllowed" type="b" access="read" />
        <signal name="MonitorsChanged" />
        <method name="GetCurrentState">
            <arg name="serial" direction="out" type="u" />
            <arg name="monitors" direction="out" type="a((ssss)a(siiddada{sv})a{sv})" />
            <arg name="logical_monitors" direction="out" type="a(iiduba(ssss)a{sv})" />
            <arg name="properties" direction="out" type="a{sv}" />
        </method>
    </interface>
</node>`;


/* a{sv} values may stay boxed in GLib.Variant after the proxy's deepUnpack() */
function unpackVariant(value) {
    return value instanceof GLib.Variant ? value.recursiveUnpack() : value;
}

export const ScreenGeometry =  GObject.registerClass({
    GTypeName: "SmartHomeScreenGeometry",
    Signals: {
        'changed': {},
    }
}, class ScreenGeometry extends GObject.Object {

    _init() {
        super._init();
        this._monitors = {};
        this._layoutMode = null;
        this._displayIndex = null;
        this._signal = null;

        this._displayConfigProxy = Gio.DBusProxy.makeProxyWrapper(DisplayConfigInterface);
        this._proxy = new this._displayConfigProxy(
            Gio.DBus.session,
            'org.gnome.Mutter.DisplayConfig',
            '/org/gnome/Mutter/DisplayConfig',
            (proxy, error) => {
                if (error) {
                    Utils.logError(error);
                    this._proxy = null;
                    return;
                }
                this._signal = this._proxy.connectSignal('MonitorsChanged',
                    async () => {
                        await this.getScreenGeometry(this._displayIndex);
                        this.emit('changed');
                    }
                );
            }
        );
    }

    getMutterMonitors() {
        return new Promise((resolve, reject) => {
            if (! this._proxy) {
                reject('no proxy');
                return;
            }

            this._proxy.GetCurrentStateRemote((currentState, error) => {
                if (error) {
                    Utils.logError(error);
                    reject(error);
                    return;
                }

                const [, physicalMonitors, logicalMonitors, properties] = currentState;

                /* start from scratch, unplugged monitors must not stay here */
                this._monitors = {};
                this._layoutMode = unpackVariant(properties?.['layout-mode']) ?? null;

                for (const logicalMonitor of logicalMonitors) {
                    const [, , scale, transform, , monitorsSpecs] = logicalMonitor;
                    for (const monitorSpecs of monitorsSpecs) {
                        const [connector, vendor, product, serial] = monitorSpecs;
                        this._monitors[connector] = {
                            'vendor': vendor,
                            'product': product,
                            'serial': serial,
                            'scale': scale,
                            'transform': transform,
                            'isCurrent': false
                        };
                    }
                }

                for (let physicalMonitor of physicalMonitors) {
                    const [[connector, , , ], modes, ] = physicalMonitor;
                    for (let mode of modes) {
                        const [, , , , , , opt_props] = mode;

                        if (unpackVariant(opt_props['is-current'])) {
                            if (! this._monitors[connector]) {
                                Utils.logError(`Monitor ${connector} not found in logical monitors!`);
                                continue;
                            }

                            this._monitors[connector]['isCurrent'] = true;
                            this._monitors[connector]['currentMode'] = {
                                'width': mode[1],
                                'height': mode[2],
                            };
                        }
                    }
                }

                resolve();
            });
        });
    }

    /**
     * Index of the gnome-shell monitor driven by the connector (the order of monitors
     * in mutter's D-Bus state is not the order of gnome-shell monitor indexes).
     *
     * @method _monitorIndexForConnector
     * @param {String} connector
     * @return {Number} index or -1
     */
    _monitorIndexForConnector(connector) {
        try {
            const monitorManager = global.backend?.get_monitor_manager?.() ??
                global.display.get_monitor_manager?.();
            if (monitorManager?.get_monitor_for_connector) {
                return monitorManager.get_monitor_for_connector(connector);
            }
        } catch (e) {
            Utils.logDebug(`Failed to get monitor for connector ${connector}: ${e}`);
        }

        return -1;
    }

    /**
     * Scale of the full-stage screenshot (Shell.Screenshot.screenshot_stage_to_content).
     * With the logical layout (scaled stage views) it is painted at the largest monitor
     * scale, with the physical layout the stage is already in physical pixels (scale 1).
     *
     * @method _stageScale
     * @param {Number} nMonitors
     * @return {Number}
     */
    _stageScale(nMonitors) {
        const display = global.display;
        let maxScale = 1;

        for (let i = 0; i < nMonitors; i++) {
            maxScale = Math.max(maxScale, display.get_monitor_scale(i));
        }

        if (maxScale === 1) {
            return 1;
        }

        /* org.gnome.Mutter.DisplayConfig: 1 = logical, 2 = physical */
        if (this._layoutMode === 1) {
            return maxScale;
        }

        if (this._layoutMode === 2) {
            Utils.logDebug(`Physical layout mode, using scale 1 for geometry detection!`);
            return 1;
        }

        /* unknown layout mode: logical monitor scaled by its scale must fit its mode */
        for (const connector of Object.keys(this._monitors)) {
            const monitor = this._monitors[connector];
            const index = this._monitorIndexForConnector(connector);

            if (! monitor['currentMode'] || index < 0 || index >= nMonitors) {
                continue;
            }

            const rect = display.get_monitor_geometry(index);
            const scale = display.get_monitor_scale(index);
            if (Math.floor(rect.width * scale) > monitor['currentMode']['width'] ||
                Math.floor(rect.height * scale) > monitor['currentMode']['height']) {
                Utils.logDebug(`Fractional scaling disabled, using scale 1 for geometry detection!`);
                return 1;
            }
        }

        return maxScale;
    }

    /**
     * Physical resolution (current mode) of every gnome-shell monitor, in the monitor's
     * current orientation.
     *
     * @method getPhysicalSizes
     * @return {Object} {<monitor index>: {width, height}}
     */
    async getPhysicalSizes() {
        const sizes = {};

        await this.getMutterMonitors();

        for (const connector of Object.keys(this._monitors)) {
            const monitor = this._monitors[connector];
            const index = this._monitorIndexForConnector(connector);

            if (! monitor['currentMode'] || index < 0) {
                continue;
            }

            let {width, height} = monitor['currentMode'];

            /* transforms 90, 270 and their flipped variants rotate the mode */
            if (monitor['transform'] % 2 === 1) {
                [width, height] = [height, width];
            }

            sizes[index] = {width, height};
        }

        return sizes;
    }

    async getScreenGeometry(displayIndex = null) {
        let res = [0, 0, -1, -1];
        let maxWidth = 0;
        let maxHeight = 0;
        this._displayIndex = displayIndex;
        let display = global.display;
        let nMonitors = display.get_n_monitors();

        try {
            await this.getMutterMonitors();
            Utils.logDebug(`Detected monitors in mutter: ${JSON.stringify(this._monitors)}, layout mode: ${this._layoutMode}`);
        } catch (e) {
            Utils.logError(`Failed to get monitors from mutter: ${e}`);
        }

        const maxScale = this._stageScale(nMonitors);

        for (let i = 0; i < nMonitors; i++) {
            let rect = global.display.get_monitor_geometry(i);
            let x = Math.ceil(rect.x * maxScale);
            let y = Math.ceil(rect.y * maxScale);
            let width = Math.floor(rect.width * maxScale);
            let height = Math.floor(rect.height * maxScale);

            Utils.logDebug(`Monitor ${i} geometry is ${rect.x},${rect.y}+${rect.width}x${rect.height} (scale ${display.get_monitor_scale(i)}), screen ${i} geometry is ${x},${y}+${width}x${height}`);

            if (maxWidth < x + width) {
                maxWidth = x + width;
            }

            if (maxHeight < y + height) {
                maxHeight = y + height;
            }

            if (displayIndex === i) {
                res = [x, y , width, height];
            }
        }

        if (displayIndex === undefined || displayIndex === null) {
            res = [0, 0 , maxWidth, maxHeight];
        }

        Utils.logDebug(`Selected screen geometry for index: ${displayIndex} is ${res[0]},${res[1]}+${res[2]}x${res[3]} max scale: ${maxScale})`);

        return res;

    }

    destroy() {
        if (this._signal && this._proxy) {
            this._proxy.disconnectSignal(this._signal);
            this._signal = null;
        }
        this._proxy = null;
        this._monitors = {};
    }
});
