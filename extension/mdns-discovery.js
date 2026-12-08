'use strict';

/**
 * extension smart-home
 * Generic mDNS / DNS-SD service discovery. Sends its own
 * multicast DNS queries over Gio sockets; message handling is in mdns.js.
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

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Soup from 'gi://Soup';
import * as Utils from './utils.js';
import * as Mdns from './mdns.js';

const DISCOVERY_TIME = 3000; /* ms */
const DISCOVERY_POLL = 50; /* ms */

/* setsockopt() constants of Linux */
const IPPROTO_IP = 0;
const IP_MULTICAST_IF = 32;

/**
 * Finds services of one DNS-SD type with its own multicast DNS queries.
 * The query is sent from a random port; responders answer such (legacy unicast)
 * query directly to that port, so port 5353 does not need to be free.
 *
 * The query is sent on every local network: the default route may lead
 * to a VPN, where the devices are not.
 *
 * Emits 'finished' when done (also when nothing could be queried); the
 * result is in services.
 *
 * @class MdnsDiscovery
 */
export const MdnsDiscovery = GObject.registerClass({
    GTypeName: 'SmartHomeMdnsDiscovery',
    Properties: {
        'service': GObject.ParamSpec.string('service', 'service', 'service', GObject.ParamFlags.READWRITE, null),
    },
    Signals: {
        'finished': {},
    }
}, class MdnsDiscovery extends GObject.Object {
    /**
     * @param {Object} props {service: e.g. '_googlecast._tcp.local'}
     */
    _init(props={}) {
        super._init(props);
        /* [{name, hostname, ip, port, txt}, ...] */
        this.services = [];
        this._sockets = [];
        this._timer = null;
        this._cancellable = null;
    }

    set service(value) {
        this._service = value;
    }

    get service() {
        return this._service;
    }

    discover() {
        if (this._cancellable) {
            return;
        }

        this._collector = new Mdns.ServiceCollector(this._service);
        this._asked = new Set();
        this._cancellable = new Gio.Cancellable();
        this._destination = Gio.InetSocketAddress.new_from_string(Mdns.MDNS_ADDRESS, Mdns.MDNS_PORT);

        Gio.File.new_for_path('/proc/net/fib_trie').load_contents_async(this._cancellable, (file, res) => {
            let addresses = [];
            try {
                let [, contents] = file.load_contents_finish(res);
                addresses = Mdns.parseLocalAddresses(new TextDecoder().decode(contents));
            } catch (e) {
                if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                    return;
                }
                Utils.logDebug(`mDNS discovery of ${this._service} can not list local addresses: ${e.message}`);
            }

            this._start(addresses);
        });
    }

    /**
     * Opens a socket per local address (or one on any address if the
     * addresses are unknown) and starts querying.
     *
     * @method _start
     * @param {Array} addresses local IPv4 addresses
     * @private
     */
    _start(addresses) {
        for (let address of addresses.length > 0 ? addresses : ['0.0.0.0']) {
            try {
                let socket = Gio.Socket.new(
                    Gio.SocketFamily.IPV4,
                    Gio.SocketType.DATAGRAM,
                    Gio.SocketProtocol.UDP
                );
                socket.set_blocking(false);
                socket.set_multicast_ttl(255);
                socket.bind(Gio.InetSocketAddress.new_from_string(address, 0), true);

                if (address !== '0.0.0.0') {
                    socket.set_option(IPPROTO_IP, IP_MULTICAST_IF, Mdns.addressToInt(address));
                }

                this._sockets.push(socket);
            } catch (e) {
                Utils.logDebug(`mDNS discovery of ${this._service} skips ${address}: ${e.message}`);
            }
        }

        if (this._sockets.length === 0) {
            Utils.logError(`mDNS discovery of ${this._service} failed: no socket could be opened.`);
            this._finish();
            return;
        }

        this._query([[this._service, Mdns.TYPE_PTR]]);

        let elapsed = 0;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DISCOVERY_POLL, () => {
            elapsed += DISCOVERY_POLL;
            this._receive();

            /* repeat the query, a single UDP datagram may get lost */
            if (elapsed === 1000 || elapsed === 2000) {
                this._query([[this._service, Mdns.TYPE_PTR]]);
            }

            if (elapsed >= DISCOVERY_TIME) {
                this._timer = null;
                this._finish();
                return GLib.SOURCE_REMOVE;
            }

            return GLib.SOURCE_CONTINUE;
        });
    }

    _query(questions) {
        let query = Mdns.buildQuery(questions);

        /* an interface that is down simply fails, the others still work */
        for (let socket of this._sockets) {
            try {
                socket.send_to(this._destination, query, null);
            } catch (e) {
                Utils.logDebug(`mDNS discovery of ${this._service} query failed: ${e.message}`);
            }
        }
    }

    _receive() {
        for (let socket of this._sockets) {
            this._receiveFrom(socket);
        }
    }

    _receiveFrom(socket) {
        while (socket.condition_check(GLib.IOCondition.IN) & GLib.IOCondition.IN) {
            let bytes;
            try {
                [bytes] = socket.receive_bytes_from(9000, 0, null);
            } catch (e) {
                if (! e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.WOULD_BLOCK)) {
                    Utils.logDebug(`mDNS discovery of ${this._service} receive failed: ${e.message}`);
                }
                return;
            }

            try {
                this._collector.addRecords(Mdns.parseMessage(bytes.toArray()));
            } catch (e) {
                Utils.logDebug(`mDNS discovery of ${this._service} ignored a malformed response: ${e.message}`);
                continue;
            }

            /* devices that did not send everything at once */
            let missing = this._collector.missingQuestions().filter(
                ([name, type]) => ! this._asked.has(`${name}/${type}`)
            );
            if (missing.length > 0) {
                missing.forEach(([name, type]) => this._asked.add(`${name}/${type}`));
                this._query(missing);
            }
        }
    }

    _closeSockets() {
        for (let socket of this._sockets) {
            try {
                socket.close();
            } catch {
                /* closing anyway */
            }
        }
        this._sockets = [];
    }

    _finish() {
        this._closeSockets();
        this._cancellable = null;

        if (this._collector) {
            this.services = this._collector.services();
        }

        Utils.logDebug(`mDNS discovered ${this._service}: ${JSON.stringify(this.services)}`);
        this.emit('finished');
    }

    /**
     * Stops a running discovery without emitting the result.
     *
     * @method cancel
     */
    cancel() {
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }

        if (this._timer) {
            GLib.Source.remove(this._timer);
            this._timer = null;
        }

        this._closeSockets();
    }
});

/**
 * Base of the device discoveries of the plugins. Browses one DNS-SD
 * service type and emits 'discoverFinished' with the result in
 * discoveredDevices (by default ip -> {hostname, port}). A subclass
 * overrides _discover() to process the found services differently,
 * e.g. to ask each device for its details with _getJson().
 *
 * cancel() stops everything without emitting the signal.
 *
 * @class DeviceDiscovery
 */
export const DeviceDiscovery = GObject.registerClass({
    GTypeName: 'SmartHomeDeviceDiscovery',
    Signals: {
        'discoverFinished': {},
    }
}, class DeviceDiscovery extends GObject.Object {
    /**
     * @param {String} service e.g. '_shelly._tcp.local'
     * @param {Object} props
     */
    _init(service, props={}) {
        super._init(props);
        this.discoveredDevices = {};
        this._service = service;
        this._cancellable = null;
        this._mdns = null;
        this._mdnsSignal = null;
    }

    discover() {
        if (this._cancellable) {
            return;
        }

        let cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;

        this._discover(cancellable).catch((e) => {
            if (! cancellable.is_cancelled()) {
                Utils.logError(`Discovery of ${this._service} failed: ${e}`);
            }
        }).then(() => {
            if (cancellable.is_cancelled()) {
                return;
            }

            this._cancellable = null;
            this.emit('discoverFinished');
        });
    }

    /**
     * Stops a running discovery without emitting the result.
     *
     * @method cancel
     */
    cancel() {
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }

        this._stopBrowse();
    }

    /**
     * Fills discoveredDevices; the default keeps the found services
     * keyed by IP address.
     *
     * @method _discover
     * @param {Gio.Cancellable} cancellable
     * @private
     */
    async _discover(cancellable) {
        let devices = {};

        for (let s of await this._browse()) {
            devices[s.ip] = {hostname: s.hostname, port: s.port};
        }

        this.discoveredDevices = devices;
    }

    /**
     * Browses the service type. The promise is left pending if the
     * discovery is cancelled.
     *
     * @method _browse
     * @return {Promise} resolves to [{name, hostname, ip, port, txt}, ...]
     * @private
     */
    _browse() {
        return new Promise((resolve) => {
            this._mdns = new MdnsDiscovery({service: this._service});
            this._mdnsSignal = this._mdns.connect('finished', (mdns) => {
                let services = mdns.services;
                this._stopBrowse();
                resolve(services);
            });
            this._mdns.discover();
        });
    }

    _stopBrowse() {
        if (! this._mdns) {
            return;
        }

        this._mdns.disconnect(this._mdnsSignal);
        this._mdns.cancel();
        this._mdns = null;
        this._mdnsSignal = null;
    }

    /**
     * Asynchronous GET of a JSON document.
     *
     * @method _getJson
     * @param {Soup.Session} session
     * @param {String} url
     * @param {Gio.Cancellable} cancellable
     * @return {Promise} resolves to the parsed JSON or null if the status is not OK
     * @private
     */
    _getJson(session, url, cancellable) {
        return new Promise((resolve, reject) => {
            let msg = Soup.Message.new('GET', url);

            session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancellable, (sess, res) => {
                try {
                    let bytes = sess.send_and_read_finish(res);

                    if (msg.status_code !== Soup.Status.OK) {
                        resolve(null);
                        return;
                    }

                    resolve(JSON.parse(new TextDecoder().decode(bytes.get_data())));
                } catch (e) {
                    reject(e);
                }
            });
        });
    }
});
