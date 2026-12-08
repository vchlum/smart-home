'use strict';

/**
 * prefs smart-home
 * JavaScript Smart home prefs - Google Cast
 *
 * @author Václav Chlumský
 * @copyright Copyright 2026, Václav Chlumský.
 */

/**
 * @license
 * The MIT License (MIT)
 *
 * Copyright (c) 2026 Václav Chlumský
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

import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import * as Utils from '../utils.js';

/**
 * Preference page - Google Cast
 *
 * @class SmartHomeGoogleCast
 * @constructor
 * @param {String} pluginID
 * @param {String} id
 * @param {Object} settings
 */
export const SmartHomeGoogleCast = GObject.registerClass({
    GTypeName: 'SmartHomeGoogleCastPrefs',
    Template: 'resource:///org/gnome/Shell/Extensions/smart-home/ui/prefs_google-cast.ui',
    InternalChildren: [
        'statusPage',
        'nameEntry',
        'roomEntry',
        'spinConnectionTimeout',
    ],
}, class SmartHomeGoogleCast extends Adw.NavigationPage {

    _init(pluginID, id, settings) {
        super._init();
        this._id = id;
        this._settings = settings;
        this.tag = pluginID;

        this._pluginSettings = this._settings.get_value(
            Utils.SETTINGS_GOOGLECAST
        ).deep_unpack();

        this._settingsignal = this._settings.connect(
            'changed',
            () => {
                this._pluginSettings = this._settings.get_value(
                    Utils.SETTINGS_GOOGLECAST
                ).deep_unpack();

                this.updateUI();
            }
        );

        this.updateUI();
    }

    updateUI() {
        if (! this._pluginSettings[this._id]) {
            return;
        }

        let deviceSettings = this._pluginSettings[this._id];

        this._statusPage.title = deviceSettings['name'];
        let description = `${deviceSettings['ip']}:${deviceSettings['port']}`;
        if (deviceSettings['model']) {
            description = `${deviceSettings['model']} - ${description}`;
        }
        this._statusPage.description = description;

        this._nameEntry.text = deviceSettings['name'] ?? this._id;
        this._roomEntry.text = deviceSettings['group'] ?? 'Google Cast';

        let connectionTimeout = Utils.GOOGLECAST_DEFAULT_TIMEOUT;
        if (deviceSettings['connection-timeout'] !== undefined) {
            connectionTimeout = Number(deviceSettings['connection-timeout']);
        }
        this._spinConnectionTimeout.value = connectionTimeout;
    }

    _writeDevicesSettings() {
        this._settings.set_value(
            Utils.SETTINGS_GOOGLECAST,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                this._pluginSettings
            )
        );
    }

    _emptyIgnored() {
        let toast = Adw.Toast.new(_("Empty value ignored."));
        toast.set_timeout(3);
        this.get_root().add_toast(toast);
    }

    _nameChanged(object) {
        if (object.text.length === 0) {
            this._emptyIgnored();
            return;
        }

        this._pluginSettings[this._id]['name'] = object.text;
        this._writeDevicesSettings();
    }

    _roomChanged(object) {
        if (object.text.length === 0) {
            this._emptyIgnored();
            return;
        }

        this._pluginSettings[this._id]['group'] = object.text;
        this._writeDevicesSettings();
    }

    _connectionTimeoutChanged(object) {
        if (! this._pluginSettings[this._id]) {
            return;
        }

        let value = String(object.value);
        if (this._pluginSettings[this._id]['connection-timeout'] === value) {
            return;
        }

        this._pluginSettings[this._id]['connection-timeout'] = value;
        this._writeDevicesSettings();
    }

    clear() {
        if (this._settingsignal) {
            this._settings.disconnect(this._settingsignal);
            this._settingsignal = null;
        }
    }
});
