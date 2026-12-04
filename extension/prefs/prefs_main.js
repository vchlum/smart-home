'use strict';

/**
 * prefs smart-home
 * JavaScript Gnome extension Smart Home - main preference page.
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

import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import GObject from 'gi://GObject';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import * as Utils from '../utils.js';
import * as SmartHomeAddDevice from './prefs_add_device.js';

import * as HomeAssistantApi from '../plugins/home-assistant/api.js';
import * as PhilipsHueBridgeApi from '../plugins/philipshue-bridge/api.js';
import * as PhilipsHueSyncboxApi from '../plugins/philipshue-syncbox/api.js';
import * as NanoleafApi from '../plugins/nanoleaf/api.js';
import * as IkeaDirigeraApi from '../plugins/ikea-dirigera/api.js';
import * as ShellyApi from '../plugins/shelly/api.js';
import * as GoogleCastApi from '../plugins/google-cast/api.js';
import * as GoogleCastV2 from '../plugins/google-cast/castv2.js';
import * as HueModel from '../screen-sync/huesync-model.js';
import * as NanoleafModel from '../screen-sync/nanoleaf-model.js';
import { isAvahiBrowseInstalled } from '../avahi.js';

export const PreferencesMain = GObject.registerClass({
    GTypeName: 'SmartHomeMain',
    Template: 'resource:///org/gnome/Shell/Extensions/smart-home/ui/prefs_main.ui',
    InternalChildren: [
        "comboPanelIconPack",
        "comboIconPack",
        "switchForceEnglish",
        "switchRememberSubmenu",
        "switchReducedPadding",
        "switchDebug",
        "httpApiRows",
        "spinApiPort",
        "entryApiToken",
        "switchApiBindAll",
        "smartHomeUniversalRows",
        "universalComboIndicatorPosition",
        "hideUnavailableUniversal",
        "philipsHomeAssistantRows",
        "philipsHueBridgeRows",
        "philipsHueDesktopSyncRows",
        "philipsHueSyncboxRows",
        "hideUnavailableNanoleaf",
        "comboIndicatorPositionNanoleaf",
        "comboDarkFadeNanoleaf",
        "scaleIntensityNanoleaf",
        "comboMirrorRateNanoleaf",
        "mergeUniversalNanoleaf",
        "hideUnavailableShelly",
        "showPowerConsumptionShelly",
        "comboIndicatorPositionShelly",
        "mergeUniversalShelly",
        "hideUnavailableGoogleCast",
        "comboIndicatorPositionGoogleCast",
        "mergeUniversalGoogleCast",
        "nanoleafRows",
        "ikeaDirigeraRows",
        "shellyRows",
        "googleCastRows",
        'homeAssistantDiscoverIcon',
        'philipsHueBridgeDiscoverIcon',
        'philipsHueSyncboxDiscoverIcon',
        'nanoleafDiscoverIcon',
        'ikeaDirigeraDiscoverIcon',
        'shellyDiscoverIcon',
        'googleCastDiscoverIcon',
        "discoverDevices",
    ],
}, class PreferencesMain extends Adw.NavigationPage {
    static _classInit(klass) {
        super._classInit(klass);

        klass.install_action('add-device-home-assistant.run', null, (widget, actionName, parameter) => {
            widget.addDialogHomeAssistant();
        });

        klass.install_action('add-device-philipshue-bridge.run', null, (widget, actionName, parameter) => {
            widget.addDialogPhilipsHueBridge();
        });

        klass.install_action('add-device-philipshue-syncbox.run', null, (widget, actionName, parameter) => {
            widget.addDialogPhilipsHueSyncbox();
        });

        klass.install_action('add-device-nanoleaf.run', null, (widget, actionName, parameter) => {
            widget.addDialogNanoleaf();
        });

        klass.install_action('add-device-ikea-dirigera.run', null, (widget, actionName, parameter) => {
            widget.addDialogIkeaDirigera();
        });

        klass.install_action('add-device-shelly.run', null, (widget, actionName, parameter) => {
            widget.addDialogShelly();
        });

        klass.install_action('add-device-google-cast.run', null, (widget, actionName, parameter) => {
            widget.addDialogGoogleCast();
        });

        klass.install_action('discover.run', null, (widget, actionName, parameter) => {
            /* Google Cast does its own mDNS queries, it needs no avahi */
            widget.discoverGoogleCast();

            if (isAvahiBrowseInstalled()) {
                widget.discoverAll();

                if (
                    widget._homeAssistantDiscoverIcon.visible ||
                    widget._philipsHueBridgeDiscoverIcon.visible ||
                    widget._philipsHueSyncboxDiscoverIcon.visible ||
                    widget._nanoleafDiscoverIcon.visible ||
                    widget._ikeaDirigeraDiscoverIcon.visible ||
                    widget._shellyDiscoverIcon.visible ||
                    widget._googleCastDiscoverIcon.visible

                ) {
                    widget._discoverDevices.subtitle = _("Sections above with discovered devices have been marked with a star.");
                } else {
                    widget._discoverDevices.subtitle = _("No new device discovered.");
                }
            }
        });

        klass.install_action('about.run', null, (widget, actionName, parameter) => {
            widget.aboutDialog();
        });

        return klass;
    }

    _init(metadata, mainDir, settings, path) {
        super._init();
        this._metadata = metadata;
        this._mainDir = mainDir;
        this._settings = settings;
        this._settingsLoaded = {};
        this._rows = {};
        this._pages = {};
        this._intensityNanoleafTimer = undefined;

        if (isAvahiBrowseInstalled()) {
            this._discoverDevices.subtitle = "";
        }

        /* cancel functions of running Google Cast discoveries and connection checks */
        this._googleCastJobs = new Set();

        this.connect('destroy', () => {
            for (let cancel of [...this._googleCastJobs]) {
                cancel();
            }
            this._googleCastJobs.clear();

            if (this._intensityNanoleafTimer !== undefined) {
                GLib.Source.remove(this._intensityNanoleafTimer);
                this._intensityNanoleafTimer = undefined;
            }
        });
    }

    writeSettings() {
        const pluginSettings = JSON.parse(JSON.stringify(this._settingsLoaded));

        for (let pluginName of Utils.PLUGIN_LIST) {
            this._settings.set_value(
                pluginName,
                new GLib.Variant(
                    Utils.SETTINGS_PLUGIN_TYPE,
                    pluginSettings[pluginName]
                )
            );
        }
    }

    async updateUI(settingsLoaded, preferencesPage) {
        this._settingsLoaded = settingsLoaded;
        
        /* Panel icon pack is offset by 1 because enum starts at 1 (no "none" option) */
        this._comboPanelIconPack.selected = this._settingsLoaded[Utils.SETTINGS_PANEL_ICONPACK] - 1;
        this._comboIconPack.selected = this._settingsLoaded[Utils.SETTINGS_ICONPACK];
        this._switchRememberSubmenu.active = this._settingsLoaded[Utils.SETTINGS_REMEMBER_OPENED_SUBMENU];
        this._switchReducedPadding.active = this._settingsLoaded[Utils.SETTINGS_REDUCED_PADDING];
        this._switchForceEnglish.active = this._settingsLoaded[Utils.SETTINGS_FORCE_ENGLISH];
        this._switchDebug.active = this._settingsLoaded[Utils.SETTINGS_DEBUG];
        this._httpApiRows.enable_expansion = this._settingsLoaded[Utils.SETTINGS_API_ENABLED];
        this._spinApiPort.value = this._settingsLoaded[Utils.SETTINGS_API_PORT];
        this._entryApiToken.text = this._settingsLoaded[Utils.SETTINGS_API_TOKEN];
        this._switchApiBindAll.active = this._settingsLoaded[Utils.SETTINGS_API_BIND_ALL];
        let universalPluginSettings = this._settingsLoaded[Utils.SETTINGS_SMARTHOME_UNIVERSAL];

        for (let i of Object.keys(this._rows)) {

            if (i.startsWith(Utils.SETTINGS_SMARTHOME_UNIVERSAL)) {
                let id = i.split('::');
                id.shift();
                id = id.join('::');
                if (universalPluginSettings && ! Object.keys(universalPluginSettings).includes(id)) {
                    this._smartHomeUniversalRows.remove(this._rows[i]);
                    delete(this._rows[i]);
                }
            }
        }

        for (let pluginName of Utils.PLUGIN_LIST) {
            for (let id of Object.keys(this._settingsLoaded[pluginName])) {
                if (id === '_general_') {
                    continue;
                }

                if (pluginName === Utils.SETTINGS_SMARTHOME_UNIVERSAL) {
                    if (! this._rows[`${pluginName}::${id}`]) {
                        await this.createUniversalDevice(id, pluginName, preferencesPage);
                    }
                    continue;
                }

                let pluginID = `${pluginName}::${id}`;

                if ((! this._rows[pluginID]) || (! this._pages[pluginID])) {
                    await this.createDeviceUI(id, pluginName, preferencesPage);
                }
            }
        }

        let universalhideUnavailable = Utils.ALL_DEFAULT_HIDE_UNAVAILABLE;
        let universalPluginIndicatorPosition = 1;
        if (universalPluginSettings['_general_']) {
            if (universalPluginSettings['_general_']['hide-unavailable'] !== undefined) {
                universalhideUnavailable = universalPluginSettings['_general_']['hide-unavailable'] === 'true';
            }

            if (universalPluginSettings['_general_']['indicator-position'] !== undefined) {
                universalPluginIndicatorPosition = Number(universalPluginSettings['_general_']['indicator-position']);
            }
        }
        this._hideUnavailableUniversal.active = universalhideUnavailable;
        this._universalComboIndicatorPosition.selected = universalPluginIndicatorPosition;

        let nanoleafSettings = this._settingsLoaded[Utils.SETTINGS_NANOLEAF];
        let nanoleafhideUnavailable = Utils.ALL_DEFAULT_HIDE_UNAVAILABLE;
        let nanoleafIndicatorPosition = 1;
        const nanoleafDarkFade = nanoleafSettings['_general_']?.['dark-fade'] ?? HueModel.DARK_FADE_DEFAULT;
        if (nanoleafSettings['_general_']) {
            if (nanoleafSettings['_general_']['hide-unavailable'] !== undefined) {
                nanoleafhideUnavailable = nanoleafSettings['_general_']['hide-unavailable'] === 'true';
            }
            if (nanoleafSettings['_general_']['indicator-position'] !== undefined) {
                nanoleafIndicatorPosition = Number(nanoleafSettings['_general_']['indicator-position']);
            }
        }
        this._hideUnavailableNanoleaf.active = nanoleafhideUnavailable;
        this._comboIndicatorPositionNanoleaf.selected = nanoleafIndicatorPosition;
        this._comboDarkFadeNanoleaf.selected = Math.max(0, HueModel.DARK_FADE_MODES.indexOf(nanoleafDarkFade));
        if (this._intensityNanoleafTimer === undefined) {
            /* don't overwrite the slider while a drag is waiting to be saved */
            this._scaleIntensityNanoleaf.set_value(
                NanoleafModel.intensityFromSetting(nanoleafSettings['_general_']?.['intensity'])
            );
        }
        this._comboMirrorRateNanoleaf.selected = NanoleafModel.MIRROR_RATES_HZ.indexOf(
            NanoleafModel.mirrorRateFromSetting(nanoleafSettings['_general_']?.['mirror-rate'])
        );
        if (Object.keys(universalPluginSettings).includes(Utils.SETTINGS_NANOLEAF)) {
            this._mergeUniversalNanoleaf.active = true;
        } else {
            this._mergeUniversalNanoleaf.active = false;
        }

        let shellySettings = this._settingsLoaded[Utils.SETTINGS_SHELLY];
        let shellyhideUnavailable = Utils.ALL_DEFAULT_HIDE_UNAVAILABLE;
        let shellyShowPowerConsumption = false;
        let shellyIndicatorPosition = 1;
        if (shellySettings['_general_']) {
            if (shellySettings['_general_']['hide-unavailable'] !== undefined) {
                shellyhideUnavailable = shellySettings['_general_']['hide-unavailable'] === 'true';
            }
            if (shellySettings['_general_']['show-power-consumption'] !== undefined) {
                shellyShowPowerConsumption = shellySettings['_general_']['show-power-consumption'] === 'true';
            }
            if (shellySettings['_general_']['indicator-position'] !== undefined) {
                shellyIndicatorPosition = Number(shellySettings['_general_']['indicator-position']);
            }
        }
        this._hideUnavailableShelly.active = shellyhideUnavailable;
        this._showPowerConsumptionShelly.active = shellyShowPowerConsumption;
        this._comboIndicatorPositionShelly.selected = shellyIndicatorPosition;
        if (Object.keys(universalPluginSettings).includes(Utils.SETTINGS_SHELLY)) {
            this._mergeUniversalShelly.active = true;
        } else {
            this._mergeUniversalShelly.active = false;
        }

        let googleCastGeneral = this._settingsLoaded[Utils.SETTINGS_GOOGLECAST]['_general_'] ?? {};
        this._hideUnavailableGoogleCast.active = googleCastGeneral['hide-unavailable'] !== undefined ?
            googleCastGeneral['hide-unavailable'] === 'true' :
            Utils.ALL_DEFAULT_HIDE_UNAVAILABLE;
        this._comboIndicatorPositionGoogleCast.selected = googleCastGeneral['indicator-position'] !== undefined ?
            Number(googleCastGeneral['indicator-position']) :
            1;
        this._mergeUniversalGoogleCast.active = Object.keys(universalPluginSettings).includes(Utils.SETTINGS_GOOGLECAST);
    }

    _panelIconPackSelected(object) {
        /* Panel icon pack enum starts at 1 (no "none" option), so add 1 to selected index */
        this._settings.set_enum(
            Utils.SETTINGS_PANEL_ICONPACK,
            object.selected + 1
        );
    }

    _iconPackSelected(object) {
        this._settings.set_enum(
            Utils.SETTINGS_ICONPACK,
            object.selected
        );
    }

    _rememberSubmenuSwitched(object) {
        this._settings.set_boolean(
            Utils.SETTINGS_REMEMBER_OPENED_SUBMENU,
            object.active
        );
    }

    _reducedPaddingSwitched(object) {
        this._settings.set_boolean(
            Utils.SETTINGS_REDUCED_PADDING,
            object.active
        );
    }

    _forceEnglichSwitched(object) {
        this._settings.set_boolean(
            Utils.SETTINGS_FORCE_ENGLISH,
            object.active
        );
    }

    _hideUnavailableNanoleafSwitched(object) {
        let pluginSettings = this._settings.get_value(
            Utils.SETTINGS_NANOLEAF
        ).deep_unpack();

        if (! pluginSettings['_general_']) {
            pluginSettings['_general_'] = {};
        }

        pluginSettings['_general_']['hide-unavailable'] = String(object.active);

        this._settings.set_value(
            Utils.SETTINGS_NANOLEAF,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                pluginSettings
            )
        );
    }

    _indicatorPositionNanoleafSelected(object) {
        let pluginSettings = this._settings.get_value(
            Utils.SETTINGS_NANOLEAF
        ).deep_unpack();

        if (! pluginSettings['_general_']) {
            pluginSettings['_general_'] = {};
        }

        pluginSettings['_general_']['indicator-position'] = String(object.selected);

        this._settings.set_value(
            Utils.SETTINGS_NANOLEAF,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                pluginSettings
            )
        );
    }

    /**
     * Write one Nanoleaf general setting (skipped when unchanged).
     *
     * @method _writeNanoleafGeneral
     * @param {String} key
     * @param {String} value
     */
    _writeNanoleafGeneral(key, value) {
        let pluginSettings = this._settings.get_value(
            Utils.SETTINGS_NANOLEAF
        ).deep_unpack();

        if (! pluginSettings['_general_']) {
            pluginSettings['_general_'] = {};
        }

        if (pluginSettings['_general_'][key] === value) {
            return;
        }

        pluginSettings['_general_'][key] = value;

        this._settings.set_value(
            Utils.SETTINGS_NANOLEAF,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                pluginSettings
            )
        );
    }

    _darkFadeNanoleafSelected(object) {
        const mode = HueModel.DARK_FADE_MODES[object.selected] ?? HueModel.DARK_FADE_DEFAULT;
        this._writeNanoleafGeneral('dark-fade', mode);
    }

    _intensityNanoleafChanged(object) {
        const value = object.get_value();

        /* save once the slider rests, not on every step of a drag */
        if (this._intensityNanoleafTimer !== undefined) {
            GLib.Source.remove(this._intensityNanoleafTimer);
        }
        this._intensityNanoleafTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
            this._intensityNanoleafTimer = undefined;

            /* setting the slider from the stored value (or the default) is no change */
            const stored = this._settings.get_value(Utils.SETTINGS_NANOLEAF).deep_unpack();
            if (Math.abs(NanoleafModel.intensityFromSetting(stored['_general_']?.['intensity']) - value) < 0.0005) {
                return GLib.SOURCE_REMOVE;
            }

            this._writeNanoleafGeneral('intensity', value.toFixed(3));
            return GLib.SOURCE_REMOVE;
        });
    }

    _mirrorRateNanoleafSelected(object) {
        const rate = NanoleafModel.MIRROR_RATES_HZ[object.selected] ?? NanoleafModel.MIRROR_RATE_DEFAULT;
        this._writeNanoleafGeneral('mirror-rate', String(rate));
    }

    _mergeUniversalNanoleafSwitched(object) {
        let universalPluginSettings = this._settings.get_value(
            Utils.SETTINGS_SMARTHOME_UNIVERSAL
        ).deep_unpack();

        if (object.active) {
            universalPluginSettings[Utils.SETTINGS_NANOLEAF] = {};
        } else {
            delete(universalPluginSettings[Utils.SETTINGS_NANOLEAF]);
        }

        this._settings.set_value(
            Utils.SETTINGS_SMARTHOME_UNIVERSAL,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                universalPluginSettings
            )
        );
    }

    _hideUnavailableShellySwitched(object) {
        let pluginSettings = this._settings.get_value(
            Utils.SETTINGS_SHELLY
        ).deep_unpack();

        if (! pluginSettings['_general_']) {
            pluginSettings['_general_'] = {};
        }

        pluginSettings['_general_']['hide-unavailable'] = String(object.active);

        this._settings.set_value(
            Utils.SETTINGS_SHELLY,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                pluginSettings
            )
        );
    }

    _showPowerConsumptionShellySwitched(object) {
        let pluginSettings = this._settings.get_value(
            Utils.SETTINGS_SHELLY
        ).deep_unpack();

        if (! pluginSettings['_general_']) {
            pluginSettings['_general_'] = {};
        }

        pluginSettings['_general_']['show-power-consumption'] = String(object.active);

        this._settings.set_value(
            Utils.SETTINGS_SHELLY,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                pluginSettings
            )
        );
    }

    _indicatorPositionShellySelected(object) {
        let pluginSettings = this._settings.get_value(
            Utils.SETTINGS_SHELLY
        ).deep_unpack();

        if (! pluginSettings['_general_']) {
            pluginSettings['_general_'] = {};
        }

        pluginSettings['_general_']['indicator-position'] = String(object.selected);

        this._settings.set_value(
            Utils.SETTINGS_SHELLY,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                pluginSettings
            )
        );
    }

    _mergeUniversalShellySwitched(object) {
        let universalPluginSettings = this._settings.get_value(
            Utils.SETTINGS_SMARTHOME_UNIVERSAL
        ).deep_unpack();

        if (object.active) {
            universalPluginSettings[Utils.SETTINGS_SHELLY] = {};
        } else {
            delete(universalPluginSettings[Utils.SETTINGS_SHELLY]);
        }

        this._settings.set_value(
            Utils.SETTINGS_SMARTHOME_UNIVERSAL,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                universalPluginSettings
            )
        );
    }

    /**
     * Writes one general setting of a plugin (skipped when unchanged).
     *
     * @method _writeGeneralSetting
     * @param {String} pluginName
     * @param {String} key
     * @param {String} value
     */
    _writeGeneralSetting(pluginName, key, value) {
        let pluginSettings = this._settings.get_value(pluginName).deep_unpack();

        if (! pluginSettings['_general_']) {
            pluginSettings['_general_'] = {};
        }

        if (pluginSettings['_general_'][key] === value) {
            return;
        }

        pluginSettings['_general_'][key] = value;

        this._settings.set_value(
            pluginName,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                pluginSettings
            )
        );
    }

    /**
     * Merges/separates the plugin into/from the universal menu.
     *
     * @method _setMergeUniversal
     * @param {String} pluginName
     * @param {Boolean} merge
     */
    _setMergeUniversal(pluginName, merge) {
        let universalPluginSettings = this._settings.get_value(
            Utils.SETTINGS_SMARTHOME_UNIVERSAL
        ).deep_unpack();

        if (Object.keys(universalPluginSettings).includes(pluginName) === merge) {
            return;
        }

        if (merge) {
            universalPluginSettings[pluginName] = {};
        } else {
            delete(universalPluginSettings[pluginName]);
        }

        this._settings.set_value(
            Utils.SETTINGS_SMARTHOME_UNIVERSAL,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                universalPluginSettings
            )
        );
    }

    _hideUnavailableGoogleCastSwitched(object) {
        this._writeGeneralSetting(Utils.SETTINGS_GOOGLECAST, 'hide-unavailable', String(object.active));
    }

    _indicatorPositionGoogleCastSelected(object) {
        this._writeGeneralSetting(Utils.SETTINGS_GOOGLECAST, 'indicator-position', String(object.selected));
    }

    _mergeUniversalGoogleCastSwitched(object) {
        this._setMergeUniversal(Utils.SETTINGS_GOOGLECAST, object.active);
    }

    _debugSwitched(object) {
        this._settings.set_boolean(
            Utils.SETTINGS_DEBUG,
            object.active
        );
    }

    _apiEnabledSwitched(object) {
        this._settings.set_boolean(
            Utils.SETTINGS_API_ENABLED,
            object.enable_expansion
        );
    }

    _apiPortChanged(object) {
        this._settings.set_int(
            Utils.SETTINGS_API_PORT,
            object.value
        );
    }

    _apiBindAllSwitched(object) {
        this._settings.set_boolean(
            Utils.SETTINGS_API_BIND_ALL,
            object.active
        );
    }

    _apiRegenerateToken() {
        let token = Utils.generateApiToken();

        this._settings.set_string(
            Utils.SETTINGS_API_TOKEN,
            token
        );

        this._entryApiToken.text = token;
    }

    _universalIndicatorPositionSelected(object) {
        let pluginSettings = this._settings.get_value(
            Utils.SETTINGS_SMARTHOME_UNIVERSAL
        ).deep_unpack();

        if (! pluginSettings['_general_']) {
            pluginSettings['_general_'] = {};
        }

        pluginSettings['_general_']['indicator-position'] = String(object.selected);
        this._settings.set_value(
            Utils.SETTINGS_SMARTHOME_UNIVERSAL,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                pluginSettings
            )
        );
    }

    _hideUnavailableUniversalSwitched(object) {
        let pluginSettings = this._settings.get_value(
            Utils.SETTINGS_SMARTHOME_UNIVERSAL
        ).deep_unpack();

        if (! pluginSettings['_general_']) {
            pluginSettings['_general_'] = {};
        }

        pluginSettings['_general_']['hide-unavailable'] = String(object.active);

        this._settings.set_value(
            Utils.SETTINGS_SMARTHOME_UNIVERSAL,
            new GLib.Variant(
                Utils.SETTINGS_PLUGIN_TYPE,
                pluginSettings
            )
        );
    }

    async createUniversalDevice(id, pluginName, preferencesPage) {
        let device = new Adw.ActionRow();
        let title = "";

        let tmp = id.split('::');
        if (tmp.length > 1) {
            title = `${this._settingsLoaded[tmp[0]][tmp[1]]['name']} - ${tmp[0]}`;
        } else {
            title = id;
        }

        device.title = title;
        device.subtitle = _("The device has been merged into universal menu. Separate it in device's settings.");



        let universalID = `${pluginName}::${id}`;
        this._rows[universalID] = device;
        this._smartHomeUniversalRows.add_row(this._rows[universalID]);
    }

    async createDeviceUI(id, pluginName, preferencesPage) {
        let devicePage;
        let rowsObject;
        let pluginID = `${pluginName}::${id}`;

        try {
            const { SmartHomeDeviceRow } = await import('./prefs_device_row.js');
            const { SmartHomeHomeAssistant } = await import('./prefs_home-assistant.js');
            const { SmartHomePhilipsHueBridge } = await import('./prefs_philipshue-bridge.js');
            const { SmartHomePhilipsHueDesktopSync } = await import('./prefs_philipshue-desktopsync.js');
            const { SmartHomePhilipsHueSyncbox } = await import('./prefs_philipshue-syncbox.js');
            const { SmartHomeNanoleaf } = await import('./prefs_nanoleaf.js');
            const { SmartHomeIkeaDirigera } = await import('./prefs_ikea-dirigera.js');
            const { SmartHomeShelly } = await import('./prefs_shelly.js');
            const { SmartHomeGoogleCast } = await import('./prefs_google-cast.js');

            GObject.type_ensure(SmartHomeDeviceRow);
            GObject.type_ensure(SmartHomePhilipsHueBridge);
            GObject.type_ensure(SmartHomePhilipsHueDesktopSync);
            GObject.type_ensure(SmartHomePhilipsHueSyncbox);
            GObject.type_ensure(SmartHomeNanoleaf);
            GObject.type_ensure(SmartHomeIkeaDirigera);
            GObject.type_ensure(SmartHomeShelly);
            GObject.type_ensure(SmartHomeGoogleCast);

            let deviceSettings = this._settingsLoaded[pluginName][id];
            let addDialog = this._checkForAddDialog(pluginName, deviceSettings);
            let deviceRow = new SmartHomeDeviceRow(pluginName, pluginID, id, deviceSettings, addDialog, this);

            switch (pluginName) {
                case Utils.SETTINGS_HOMEASSISTANT:
                    rowsObject = this._philipsHomeAssistantRows;
                    devicePage = new SmartHomeHomeAssistant(pluginID, id, this._settings);
                    break;

                case Utils.SETTINGS_PHILIPSHUEBRIDGE:
                    rowsObject = this._philipsHueBridgeRows;
                    devicePage = new SmartHomePhilipsHueBridge(pluginID, id, this._settings);
                    break;

                case Utils.SETTINGS_PHILIPSHUEDESKTOPSYNC:
                    rowsObject = this._philipsHueDesktopSyncRows;
                    devicePage = new SmartHomePhilipsHueDesktopSync(pluginID, id, this._settings);
                    break;

                case Utils.SETTINGS_PHILIPSHUESYNCBOX:
                    rowsObject = this._philipsHueSyncboxRows;
                    devicePage = new SmartHomePhilipsHueSyncbox(pluginID, id, this._settings);
                    break;

                case Utils.SETTINGS_NANOLEAF:
                    rowsObject = this._nanoleafRows;
                    devicePage = new SmartHomeNanoleaf(pluginID, id, this._settings);
                    break;

                case Utils.SETTINGS_IKEADIRIGERA:
                    rowsObject = this._ikeaDirigeraRows;
                    devicePage = new SmartHomeIkeaDirigera(pluginID, id, this._settings);
                    break;

                case Utils.SETTINGS_SHELLY:
                    rowsObject = this._shellyRows;
                    devicePage = new SmartHomeShelly(pluginID, id, this._settings);
                    break;

                case Utils.SETTINGS_GOOGLECAST:
                    rowsObject = this._googleCastRows;
                    devicePage = new SmartHomeGoogleCast(pluginID, id, this._settings);
                    break;

                default:
                    return;
            }

            this._removeTmpRow(
                rowsObject,
                deviceRow.pluginName,
                deviceRow.ip,
                /* a speaker group shares the IP address with a device */
                pluginName === Utils.SETTINGS_GOOGLECAST ? deviceRow.port : undefined
            );

            this._rows[pluginID] = deviceRow;
            this._rows[pluginID].connect(
                'trashMe',
                (object) => {
                    let alert = new Adw.AlertDialog({
                        heading: _("Remove device?"),
                        body: _("This can not be undone. Settings related to the device will be lost.")
                    });
                    alert.add_response('cancel', _("Cancel"));
                    alert.add_response('remove', _("Remove"));

                    alert.set_response_appearance(
                        'remove',
                        Adw.ResponseAppearance.DESTRUCTIVE
                    );

                    alert.present(this);
                    alert.choose(this, null,
                        (dialog, response) => {
                            if (dialog.choose_finish(response) === 'remove') {
                                rowsObject.remove(object);
                                preferencesPage.remove(this._pages[pluginID]);
                                this._pages[pluginID].clear();
                                delete(this._pages[pluginID]);
                                delete(this._rows[pluginID]);
                                delete(this._settingsLoaded[pluginName][id]);
                                this.writeSettings();

                                if (this._settingsLoaded[Utils.SETTINGS_SMARTHOME_UNIVERSAL] &&
                                    this._settingsLoaded[Utils.SETTINGS_SMARTHOME_UNIVERSAL][pluginID] !== undefined) {

                                    delete(this._settingsLoaded[Utils.SETTINGS_SMARTHOME_UNIVERSAL][pluginID]);
                                    this.writeSettings();
                                }
                            }
                        }
                    );
                }
            );

            this._pages[pluginID] = devicePage;
            rowsObject.add_row(this._rows[pluginID]);
            preferencesPage.add(devicePage);
        } catch (e) {
            Utils.logError(`${e}\n${e.stack}`)
        }
    }

    async createDeviceTmpUI(id, pluginName, settings) {
        let rowsObject;
        let pluginID = `${pluginName}::${id}`;

        try {
            const { SmartHomeDeviceRow } = await import('./prefs_device_row.js');

            GObject.type_ensure(SmartHomeDeviceRow);

            let deviceSettings = settings;
            let addDialog = this._checkForAddDialog(pluginName, deviceSettings);
            let deviceRow = new SmartHomeDeviceRow(pluginName, pluginID, id, deviceSettings, addDialog, this);

            switch (pluginName) {
                case Utils.SETTINGS_HOMEASSISTANT:
                    rowsObject = this._philipsHomeAssistantRows;
                    break;

                case Utils.SETTINGS_PHILIPSHUEBRIDGE:
                    rowsObject = this._philipsHueBridgeRows;
                    break;

                case Utils.SETTINGS_PHILIPSHUEDESKTOPSYNC:
                    rowsObject = this._philipsHueDesktopSyncRows;
                    break;

                case Utils.SETTINGS_PHILIPSHUESYNCBOX:
                    rowsObject = this._philipsHueSyncboxRows;
                    break;

                case Utils.SETTINGS_NANOLEAF:
                    rowsObject = this._nanoleafRows;
                    break;

                case Utils.SETTINGS_IKEADIRIGERA:
                    rowsObject = this._ikeaDirigeraRows;
                    break;

                case Utils.SETTINGS_SHELLY:
                    rowsObject = this._shellyRows;
                    break;

                case Utils.SETTINGS_GOOGLECAST:
                    rowsObject = this._googleCastRows;
                    break;

                default:
                    return;
            }

            this._removeTmpRow(
                rowsObject,
                deviceRow.pluginName,
                deviceRow.ip,
                /* a speaker group shares the IP address with a device */
                pluginName === Utils.SETTINGS_GOOGLECAST ? deviceRow.port : undefined
            );

            this._rows[pluginID] = deviceRow;
            this._rows[pluginID].connect(
                'trashMe',
                (object) => {
                    rowsObject.remove(object);
                    delete(this._rows[pluginID]);
                }
            );

            rowsObject.add_row(this._rows[pluginID]);
        } catch (e) {
            Utils.logError(`${e}\n${e.stack}`)
        }
    }

    _removeTmpRow(rowsObject, pluginName, ip, port = undefined) {
        for (let pluginID in this._rows) {
            let existingRow = this._rows[pluginID];

            if (Object.keys(this._pages).includes(pluginID)) {
                continue;
            }

            if (port !== undefined && Number(existingRow.port) !== Number(port)) {
                continue;
            }

            if (existingRow.pluginName === pluginName && existingRow.ip === ip) {
                rowsObject.remove(this._rows[pluginID]);
                delete(this._rows[pluginID]);
            }
        }
    }

    _checkForAddDialog(pluginName, deviceSettings) {
        let hasAccess = this.hasAccess(pluginName, deviceSettings);
        let addDialog = null;
        if (! hasAccess) {
            switch(pluginName) {
                case Utils.SETTINGS_HOMEASSISTANT:
                    addDialog = this.addDialogHomeAssistant;
                    break;
                case Utils.SETTINGS_PHILIPSHUEBRIDGE:
                    addDialog = this.addDialogPhilipsHueBridge;
                    break;
                case Utils.SETTINGS_PHILIPSHUESYNCBOX:
                    addDialog = this.addDialogPhilipsHueSyncbox;
                    break;
                case Utils.SETTINGS_NANOLEAF:
                    addDialog = this.addDialogNanoleaf;
                    break;
                case Utils.SETTINGS_IKEADIRIGERA:
                    addDialog = this.addDialogIkeaDirigera;
                    break;
                case Utils.SETTINGS_SHELLY:
                    addDialog = this.addDialogShelly;
                    break;
                case Utils.SETTINGS_GOOGLECAST:
                    addDialog = this.addDialogGoogleCast;
                    break;
                default:
                    break;
            }
        }

        return addDialog;
    }

    hasAccess(pluginName, deviceSettings) {
        let hasAccess = false;
        if (!deviceSettings) {
            return false;
        }

        switch(pluginName) {
            case Utils.SETTINGS_HOMEASSISTANT:
                if (deviceSettings['accessToken'] !== undefined && deviceSettings['accessToken'].length > 0) {
                    hasAccess = true;
                }
                break;
            case Utils.SETTINGS_PHILIPSHUEBRIDGE:
                if (deviceSettings['username'] !== undefined && deviceSettings['username'].length > 0) {
                    hasAccess = true;
                }
                break;
            case Utils.SETTINGS_PHILIPSHUESYNCBOX:
                if (deviceSettings['accessToken'] !== undefined && deviceSettings['accessToken'].length > 0) {
                    hasAccess = true;
                }
                break;
            case Utils.SETTINGS_NANOLEAF:
                if (deviceSettings['auth_token'] !== undefined && deviceSettings['auth_token'].length > 0) {
                    hasAccess = true;
                }
                break;
            case Utils.SETTINGS_IKEADIRIGERA:
                if (deviceSettings['accessToken'] !== undefined && deviceSettings['accessToken'].length > 0) {
                    hasAccess = true;
                }
                break;
            case Utils.SETTINGS_SHELLY:
            case Utils.SETTINGS_GOOGLECAST:
                if (deviceSettings['access'] !== undefined && deviceSettings['access'] === 'true') {
                    hasAccess = true;
                }
                break;
            default:
                break;
        }

        return hasAccess;
    }

    checkIpExists(pluginName, ip) {
        for (let i in this._rows) {
            if (this._rows[i].ip === ip && this._rows[i].pluginName === pluginName && Object.keys(this._pages).includes(i)) {
                let toast = Adw.Toast.new(_("IP address already registered."));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);
                return true;
            }
        }
        return false;
    }

    addDialogHomeAssistant(ipAddress = null, port = 8123) {
        let add = new SmartHomeAddDevice.SmartHomeAddDevice(
            "Home Assistant",
            _("Please, insert Home Assistant IP address and an access token."),
            ipAddress
        );
        add.connect(
            'ipAdded',
            this._addDialogHomeAssistantCallback.bind(this)
        );

        add.allowUrl(_("IP address or URL (e.g.: 'http://ha')"));
        add.showPortDefault(port);
        add.showToken();

        add.present(this);
    }

    addDialogPhilipsHueBridge(ipAddress = null) {
        let add = new SmartHomeAddDevice.SmartHomeAddDevice(
            "Philips Hue bridge",
            _("Insert IP and press 'Add'."),
            ipAddress
        );
        add.connect(
            'ipAdded',
            this._addDialogPhilipsHueBridgeCallback.bind(this)
        );

        add.present(this);
    }

    addDialogPhilipsHueSyncbox(ipAddress = null) {
        let add = new SmartHomeAddDevice.SmartHomeAddDevice(
            "Philips Hue syncbox",
            _("Insert IP and press 'Add'."),
            ipAddress
        );
        add.connect(
            'ipAdded',
            this._addDialogPhilipsHueSyncboxCallback.bind(this)
        );

        add.present(this);
    }

    addDialogNanoleaf(ipAddress = null) {
        let add = new SmartHomeAddDevice.SmartHomeAddDevice(
            "Nanoleaf",
            _("On the Nanoleaf controller, hold the on-off button for 5-7 seconds until the LED starts flashing. Alternatively, allow the API pairing in the app. Depends on your light. While the LED is flashing, press the 'Add' button."),
            ipAddress
        );
        add.connect(
            'ipAdded',
            this._addDialogNanoleafCallback.bind(this)
        );

        add.present(this);
    }

    addDialogIkeaDirigera(ipAddress = null) {
        let add = new SmartHomeAddDevice.SmartHomeAddDevice(
            "Ikea Dirigera",
            _("Insert IP and press 'Add'."),
            ipAddress
        );
        add.connect(
            'ipAdded',
            this._addDialogIkeaDirigeraCallback.bind(this)
        );

        add.present(this);
    }

    addDialogShelly(ipAddress = null) {
        let add = new SmartHomeAddDevice.SmartHomeAddDevice(
            "Shelly",
            _("Insert IP address, user name, and password (if not set, leave empty) then press 'Add'."),
            ipAddress
        );
        add.connect(
            'ipAdded',
            this._addDialogShellyCallback.bind(this)
        );

        add.showUserAndPass(
            "admin",
            _("Username (use 'admin' for Gen 2+)"),
            _("Password (leave empty if not set)")
        );
        add.present(this);
    }

    addDialogGoogleCast(ipAddress = null, port = null) {
        let add = new SmartHomeAddDevice.SmartHomeAddDevice(
            "Google Cast",
            _("Insert IP address and port of the device, then press 'Add'. A speaker group has its own port."),
            ipAddress
        );
        add.connect(
            'ipAdded',
            this._addDialogGoogleCastCallback.bind(this)
        );

        add.showPortDefault(port ? port : GoogleCastV2.DEFAULT_PORT);
        add.present(this);
    }

    _addDialogHomeAssistantCallback(object) {
        const rIp = new RegExp('^[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}$');
        if (! rIp.test(object.ip)) {
            object.ip = object.ip.toLowerCase();
            const rUrl = new RegExp('^(https?://[^:/]+):?([0-9]*).*$');
            const res = object.ip.match(rUrl);
            if (res && res[0] && res[1]) {
                object.ip = res[1];
                if (res[2]) {
                    object.port = res[2];
                }
            } else {
                let toast = Adw.Toast.new(_("Invalid URL."));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);
                return;
            }
        }

        if (this.checkIpExists(Utils.SETTINGS_HOMEASSISTANT, object.ip)) {
            return;
        }

        let bridge = new HomeAssistantApi.HomeAssistantBridge({
            ip: object.ip,
            port: object.port,
            token: object.accessToken
        });

        bridge.connect(
            'config',
            () => {
                let name = bridge.data['location_name'].replace(/\s+/g,"_");

                this._settingsLoaded[Utils.SETTINGS_HOMEASSISTANT][object.ip] = {
                    'ip': object.ip,
                    'port': object.port,
                    'accessToken': object.accessToken,
                    'name': name
                }

                let toast = Adw.Toast.new("Connected");
                toast.set_timeout(3);
                this.get_root().add_toast(toast);

                this.writeSettings();
            }
        );

        bridge.connect(
            'connection-problem',
            () => {
                let toast = Adw.Toast.new(_("Failed to connect to the device."));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);
            }
        )

        bridge.getConfig();

        object.close();
    };

    _addDialogPhilipsHueBridgeCallback(object) {
        let buttonDialog =  new Adw.AlertDialog({
            heading: "Philips Hue bridge",
            body: _("Press the button on the bridge and click 'Add'.")
        });
        buttonDialog.add_response('cancel', _("Cancel"));
	    buttonDialog.add_response('add', _("Add"));
        buttonDialog.connect(
            "response",
            (__, response) => {
                if (response !== "add") {
                    return;
                }

                this._addDialogPhilipsHueBridgeButton(object);
        });
        buttonDialog.present(this);
    }

    _addDialogPhilipsHueBridgeButton(object) {
        if (this.checkIpExists(Utils.SETTINGS_PHILIPSHUEBRIDGE, object.ip)) {
            return;
        }

        let bridge = new PhilipsHueBridgeApi.PhilipsHueBridge({
            ip: object.ip
        });

        bridge.connect(
            'new-user',
            (object) => {
                object.getAll();
            }
        );

        bridge.connect(
            'all-data',
            (object) => {
                let id;
                let bridgeId;
                let name;

                for (let i of object.data['data']) {
                    if (i['type'] === 'bridge') {
                        id = i['owner']['rid'];
                        bridgeId = i['bridge_id'];
                    }
                }

                for (let i of object.data['data']) {
                    if (i['id'] === id) {
                        name = i['metadata']['name'];
                    }
                }

                this._settingsLoaded[Utils.SETTINGS_PHILIPSHUEBRIDGE][bridgeId] = {
                    'ip': object.ip,
                    'username': object.username,
                    'clientkey': object.clientkey,
                    'name': name
                }

                let toast = Adw.Toast.new(_("Connected"));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);

                this.writeSettings();
            }
        )

        bridge.connect(
            'connection-problem',
            () => {
                let toast = Adw.Toast.new(_("Failed to connect to the device."));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);
            }
        )

        bridge.createUser();

        object.close();
    }

    _addDialogPhilipsHueSyncboxCallback(object) {
        if (this.checkIpExists(Utils.SETTINGS_PHILIPSHUESYNCBOX, object.ip)) {
            return;
        }

        object.close();

        let alert = new Adw.AlertDialog();
        alert.heading = "Philips Hue syncbox";
        alert.body = _("While this dialog is shown, hold the button on HDMI sync box until the led blinks green (~3 seconds) and release.");

        let syncbox = new PhilipsHueSyncboxApi.PhilipsHueSyncBox ({
            ip: object.ip,
            cert: this._mainDir.get_path() + "/crypto/hsb_cacert.pem"
        });

        alert.connect(
            'response',
            syncbox.stopRegistration.bind(syncbox)
        );

        alert.present(this);

        syncbox.connect(
            'registration-complete',
            (object) => {
                object.getDeviceState();
            }
        );

        syncbox.connect(
            'device-state',
            (object) => {
                let id = object.data["device"]["uniqueId"];
                let name = object.data["device"]["name"];

                this._settingsLoaded[Utils.SETTINGS_PHILIPSHUESYNCBOX][id] = {
                    'ip': object.ip,
                    'registrationId': object.registrationId,
                    'accessToken': object.token,
                    'name': name
                }

                let toast = Adw.Toast.new(_("Connected"));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);

                this.writeSettings();
                alert.close();
            }
        );

        const failed = () => {
            let toast = Adw.Toast.new("Failed to connect to the device.");
            toast.set_timeout(3);
            this.get_root().add_toast(toast);
            alert.close();
        }

        syncbox.connect(
            'registration-failed',
            failed
        )

        syncbox.createRegistration();
    }

    _addDialogNanoleafCallback(object) {
        if (this.checkIpExists(Utils.SETTINGS_NANOLEAF, object.ip)) {
            return;
        }

        let device = new NanoleafApi.NanoleafDevice({
            ip: object.ip
        });

        device.connect(
            'authorized',
            (object) => {
                object.getDeviceInfo();
            }
        );

        device.connect(
            'all-data',
            (object) => {
                let id = object.allData["serialNo"];
                let name = object.allData["name"];

                this._settingsLoaded[Utils.SETTINGS_NANOLEAF][id] = {
                    'ip': object.ip,
                    'port': object.port,
                    'auth_token': object.token,
                    'name': name,
                    'group': "undefined"
                }

                let toast = Adw.Toast.new(_("Connected"));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);

                this.writeSettings();
            }
        );

        device.connect(
            'connection-problem',
            () => {
                let toast = Adw.Toast.new(_("Failed to connect to the device."));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);
            }
        )

        device.authorizate();

        object.close();
    }

    _addDialogIkeaDirigeraCallback(object) {
        if (this.checkIpExists(Utils.SETTINGS_IKEADIRIGERA, object.ip)) {
            return;
        }

        let alert = new Adw.AlertDialog();
        alert.heading = "Ikea Dirigera";
        alert.body = _("Press the button on the bridge.");

        let bridge = new IkeaDirigeraApi.IkeaDirigeraBridge({
            ip: object.ip,
        });

        bridge.connect(
            'code-challenge',
            (object) => {
                const code = object.data['code'];
                alert.present(this);
                object.getAuthorized(code);
            }
        );

        bridge.connect(
            'authorization-succeed',
            (object) => {
                alert.close();
                object.getAll();
            }
        );

        bridge.connect(
            'all-data',
            (object) => {
                let bridgeId = "";
                let name = "";
                for (let i of object.data) {
                    if (i['type'] === 'gateway') {
                        bridgeId = i['attributes']['serialNumber'];
                        name = i['attributes']['customName'];
                    }
                }

                this._settingsLoaded[Utils.SETTINGS_IKEADIRIGERA][bridgeId] = {
                    'ip': object.ip,
                    'accessToken': object.token,
                    'name': name
                }

                let toast = Adw.Toast.new(_("Connected"));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);

                this.writeSettings();
            }
        );

        const failed = () => {
            let toast = Adw.Toast.new(`${_("Failed to connect to the device.")} ${bridge.data["error"]}`);
            toast.set_timeout(3);
            this.get_root().add_toast(toast);
            alert.close();
        }

        bridge.connect(
            'authorization-failed',
            failed
        );

        bridge.createCodeChallenge();

        object.close();
    }

    _addDialogShellyCallback(object) {
        if (this.checkIpExists(Utils.SETTINGS_SHELLY, object.ip)) {
            return;
        }

        let device = new ShellyApi.ShellyDevice({
            id: object.ip,
            ip: object.ip,
            username: object.username ? object.username : "",
            password: object.password ? object.password : "",
            gen: 0
        });

        device.connect(
            'shelly',
            (object) => {
                let id = object.data["id"] ? object.data["id"] : null;
                if (!id && object.data["type"] && object.data["mac"]) {
                    id = `${object.data["type"]}_${object.data["mac"]}`
                }
                if (!id) {
                    id = object.ip;
                }

                let name = object.data["name"];
                if (!name) {
                    name = id;
                }

                let gen = 1;
                if (object.data["gen"]) {
                    gen = object.data["gen"];
                }

                this._settingsLoaded[Utils.SETTINGS_SHELLY][id] = {
                    'ip': object.ip,
                    'name': name,
                    'username': object.username,
                    'password': object.password,
                    'gen': gen.toString(),
                    'group': "undefined",
                    'access': 'true'
                }

                let toast = Adw.Toast.new(_("Connected"));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);

                this.writeSettings();
            }
        );

        device.connect(
            'connection-problem',
            () => {
                let toast = Adw.Toast.new(_("Failed to connect to the device."));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);
            }
        )

        device.getShelly();

        object.close();
    }

    _addDialogGoogleCastCallback(object) {
        let ip = object.ip;
        let port = Number(object.port) || GoogleCastV2.DEFAULT_PORT;

        for (let id in this._settingsLoaded[Utils.SETTINGS_GOOGLECAST]) {
            let s = this._settingsLoaded[Utils.SETTINGS_GOOGLECAST][id];
            if (s['ip'] === ip && Number(s['port']) === port) {
                let toast = Adw.Toast.new(_("IP address already registered."));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);
                return;
            }
        }

        object.close();

        /* the cast UUID keeps the device identified if its IP address changes */
        this._runGoogleCastDiscovery((discovery) => {
            let info = Object.values(discovery.discoveredDevices).find(
                d => d['ip'] === ip && d['port'] === port
            );
            this._addGoogleCastVerify(ip, port, info);
        });
    }

    /**
     * Connects to the cast device and stores it once it answers.
     *
     * @method _addGoogleCastVerify
     * @param {String} ip
     * @param {Number} port
     * @param {Object} info discovered {id, name, model} or null
     * @private
     */
    _addGoogleCastVerify(ip, port, info) {
        let id = info ? info['id'] : GoogleCastV2.fallbackId(ip, port);
        let device = new GoogleCastApi.CastDevice({id: id, ip: ip, port: port});
        let done = false;
        let timer = null;
        let signals = [];

        /* stops the check: the timer and the connection must not outlive the page */
        const cancel = () => {
            done = true;
            this._googleCastJobs.delete(cancel);

            if (timer) {
                GLib.Source.remove(timer);
                timer = null;
            }

            signals.forEach(signal => device.disconnect(signal));
            signals = [];
            device.disconnectDevice();
        };

        const finish = (ok) => {
            if (done) {
                return;
            }
            cancel();

            if (! ok) {
                let toast = Adw.Toast.new(_("Failed to connect to the device."));
                toast.set_timeout(3);
                this.get_root().add_toast(toast);
                return;
            }

            this._settingsLoaded[Utils.SETTINGS_GOOGLECAST][id] = {
                'ip': ip,
                'port': String(port),
                'name': info ? info['name'] : ip,
                'model': info ? info['model'] : '',
                'group': 'Google Cast',
                'access': 'true'
            };

            let toast = Adw.Toast.new(_("Connected"));
            toast.set_timeout(3);
            this.get_root().add_toast(toast);

            this.writeSettings();
        };

        signals.push(device.connect('status', () => finish(true)));
        signals.push(device.connect('connection-problem', () => finish(false)));
        this._googleCastJobs.add(cancel);

        timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, Utils.GOOGLECAST_DEFAULT_TIMEOUT * 2, () => {
            timer = null;
            finish(false);
            return GLib.SOURCE_REMOVE;
        });

        device.connectDevice();
    }

    discoverAll() {
        try {
            let discoveryHomeAssistant = new HomeAssistantApi.DiscoveryHomeAssistant();
            discoveryHomeAssistant.connect(
                'discoverFinished',
                this._discoveryHomeAssistantCallback.bind(this)
            );
            discoveryHomeAssistant.discover();

            let discoveryPhilipsHueBridges = new PhilipsHueBridgeApi.DiscoveryPhilipsHueBridges();
            discoveryPhilipsHueBridges.connect(
                'discoverFinished',
                this._discoveryPhilipsHueBridgesCallback.bind(this)
            );
            discoveryPhilipsHueBridges.discover();

            let discoveryPhilipsHueSyncBoxes = new PhilipsHueSyncboxApi.DiscoveryPhilipsSyncBox(this._mainDir);
            discoveryPhilipsHueSyncBoxes.connect(
                'discoverFinished',
                this.discoveryPhilipsHueSyncBoxesCallback.bind(this)
            )
            discoveryPhilipsHueSyncBoxes.discover();

            let discoverNanoleafs = new NanoleafApi.DiscoveryNanoleafs();
            discoverNanoleafs.connect(
                'discoverFinished',
                this._discoverNanoleafsCallback.bind(this)
            )
            discoverNanoleafs.discover();

            let discoverIkeaDirigeraBridges = new IkeaDirigeraApi.DiscoveryIkeaDirigera();
            discoverIkeaDirigeraBridges.connect(
                'discoverFinished',
                this._discoverIkeaDirigeraBridgesCallback.bind(this)
            )
            discoverIkeaDirigeraBridges.discover();

            let discoverShelly = new ShellyApi.DiscoveryShelly();
            discoverShelly.connect(
                'discoverFinished',
                this._discoverShellyCallback.bind(this)
            )
            discoverShelly.discover();

        } catch (e) {
            Utils.logError(`${e}\n${e.stack}`);
        }
    }

    async _discoveryHomeAssistantCallback(object) {
        for (let ha in object.discovered) {
            let pluginName = Utils.SETTINGS_HOMEASSISTANT;

            let id = ha;
            let ip = ha;

            let found = false;
            for (let i in this._rows) {
                if (this._rows[i].ip === ip && this._rows[i].pluginName === pluginName) {
                    found = true;
                    break;
                }
            }
            if (found) { continue; }

            this._homeAssistantDiscoverIcon.visible = true;

            await this.createDeviceTmpUI(
                id,
                pluginName,
                {
                    'ip': ip,
                    'port': Number(object.discovered[ha]['port']),
                    'name': object.discovered[ha]['hostname']
                }
            );
        }
    }

    async _discoveryPhilipsHueBridgesCallback(object) {
        for (let bridge of object.discoveredBridges) {
            let pluginName = Utils.SETTINGS_PHILIPSHUEBRIDGE;

            let id = bridge['bridgeid'];
            let ip = bridge['internalipaddress'];

            let found = false;
            for (let i in this._rows) {
                if (this._rows[i].ip === ip && this._rows[i].pluginName === pluginName) {
                    found = true;
                    break;
                }
            }
            if (found) { continue; }

            this._philipsHueBridgeDiscoverIcon.visible = true;

            await this.createDeviceTmpUI(
                id,
                pluginName,
                { 'ip': ip, 'name': bridge['name'] }
            );
        }
    }

    async discoveryPhilipsHueSyncBoxesCallback(object) {
        for (let syncbox of object.discoveredSyncBox) {
            let pluginName = Utils.SETTINGS_PHILIPSHUESYNCBOX;
            let id = syncbox['uniqueId'];
            let ip = syncbox['ipAddress'];

            let found = false;
            for (let i in this._rows) {
                if (this._rows[i].ip === ip && this._rows[i].pluginName === pluginName) {
                    found = true;
                    break;
                }
            }
            if (found) { continue; }

            this._philipsHueSyncboxDiscoverIcon.visible = true;

            await this.createDeviceTmpUI(
                id,
                pluginName,
                { 'ip': ip, 'name': syncbox['name'] }
            );
        }
    }

    async _discoverNanoleafsCallback(object) {
        let discovered = object.discoveredDevices;
        for (let ip in discovered) {
            let pluginName = Utils.SETTINGS_NANOLEAF;
            let id = discovered[ip]['hostname'];

            let found = false;
            for (let i in this._rows) {
                if (this._rows[i].ip === ip && this._rows[i].pluginName === pluginName) {
                    found = true;
                    break;
                }
            }
            if (found) { continue; }

            this._nanoleafDiscoverIcon.visible = true;

            await this.createDeviceTmpUI(
                id,
                pluginName,
                { 'ip': ip, 'name': discovered[ip]['hostname'] }
            );
        }
    }

    async _discoverIkeaDirigeraBridgesCallback(object) {
        let discovered = object.discoveredBridges;
        for (let ip in discovered) {
            let pluginName = Utils.SETTINGS_IKEADIRIGERA;
            let id = discovered[ip]['hostname'];

            let found = false;
            for (let i in this._rows) {
                if (this._rows[i].ip === ip && this._rows[i].pluginName === pluginName) {
                    found = true;
                    break;
                }
            }
            if (found) { continue; }

            this._ikeaDirigeraDiscoverIcon.visible = true;

            await this.createDeviceTmpUI(
                id,
                pluginName,
                { 'ip': ip, 'name': discovered[ip]['hostname'] }
            );
        }
    }

    async _discoverShellyCallback(object) {
        let discovered = object.discoveredDevices;
        for (let ip in discovered) {
            let pluginName = Utils.SETTINGS_SHELLY;
            let id = discovered[ip]['hostname'];

            let found = false;
            for (let i in this._rows) {
                if (this._rows[i].ip === ip && this._rows[i].pluginName === pluginName) {
                    found = true;
                    break;
                }
            }
            if (found) { continue; }

            this._shellyDiscoverIcon.visible = true;

            await this.createDeviceTmpUI(
                id,
                pluginName,
                { 'ip': ip, 'name': discovered[ip]['hostname'], 'access': 'false' }
            );
        }
    }

    /**
     * Runs a Google Cast discovery that is cancelled with the page.
     *
     * @method _runGoogleCastDiscovery
     * @param {Function} callback called with the finished discovery
     * @private
     */
    _runGoogleCastDiscovery(callback) {
        let discovery = new GoogleCastApi.DiscoveryGoogleCast();
        let signal;

        const cancel = () => {
            discovery.disconnect(signal);
            discovery.cancel();
            this._googleCastJobs.delete(cancel);
        };

        signal = discovery.connect('discoverFinished', () => {
            discovery.disconnect(signal);
            this._googleCastJobs.delete(cancel);
            callback(discovery);
        });

        this._googleCastJobs.add(cancel);
        discovery.discover();
    }

    discoverGoogleCast() {
        this._runGoogleCastDiscovery(this._discoverGoogleCastCallback.bind(this));
    }

    async _discoverGoogleCastCallback(object) {
        let pluginName = Utils.SETTINGS_GOOGLECAST;
        let discovered = object.discoveredDevices;

        for (let id in discovered) {
            let ip = discovered[id]['ip'];
            let port = discovered[id]['port'];

            if (this._settingsLoaded[pluginName][id]) {
                continue;
            }

            let found = false;
            for (let i in this._rows) {
                if (this._rows[i].pluginName === pluginName &&
                    this._rows[i].ip === ip &&
                    Number(this._rows[i].port) === port) {

                    found = true;
                    break;
                }
            }
            if (found) { continue; }

            this._googleCastDiscoverIcon.visible = true;
            this._discoverDevices.subtitle = _("Sections above with discovered devices have been marked with a star.");

            await this.createDeviceTmpUI(
                id,
                pluginName,
                {
                    'ip': ip,
                    'port': port,
                    'name': discovered[id]['name'],
                    'access': 'false'
                }
            );
        }
    }

    aboutDialog() {
        let releaseNotes = [];
        let decoder = new TextDecoder();
        const [ok, changelog] = GLib.file_get_contents(this._mainDir.get_path() + '/CHANGELOG.md');
        if (ok) {
            let ul = false;
            for (let line of decoder.decode(changelog).split("\n")) {
                if (line.startsWith("## ")) {
                    line = line.replace("## ", "");
                    if (ul) { releaseNotes.push('</ul>'); };
                    ul = false;
                    releaseNotes.push(`<p>${line}</p>`);
                }
                if (line.startsWith(" * ")) {
                    if (! ul) { releaseNotes.push('<ul>'); };
                    ul = true;
                    line = line.replace(" * ", "");
                    releaseNotes.push(`<li>${line}</li>`);
                }
            }
            if (ul) { releaseNotes.push('</ul>'); };
        }

        let about = new Adw.AboutDialog({
            application_name: this._metadata.name,
            developer_name: "Václav Chlumský",
            copyright: "© 2025 Václav Chlumský",
            license_type: Gtk.License.MIT_X11,
            version: `${this._metadata.version}`,
            website: "https://github.com/vchlum/smart-home",
            issue_url: "https://github.com/vchlum/smart-home/issues",
            developers: ["Václav Chlumský <chlumskyvaclav@gmail.com>",
"Dhiego Silva https://github.com/dhiegosilva",
"Swapnil Devesh https://github.com/sidevesh",
"Anna Simmons https://github.com/LinuxSBC"
],
            translator_credits: `[DE] Christian Lauinger https://github.com/ChrisLauinger77
[DE] Christoph Thiede https://github.com/LinqLover
[PL] Ly https://github.com/pkly`,
            release_notes: releaseNotes.join(""),
            /*
            designers: [""],
            artists: [""]*/
        });
        /*
        about.add_credit_section(_("Contributors"), [""]);*/
        about.present(this);
    }
 });
