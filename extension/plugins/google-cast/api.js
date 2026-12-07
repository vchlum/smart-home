'use strict';

/**
 * extension smart-home
 * JavaScript Google Cast API.
 * Talks the CASTV2 protocol directly over TLS, no dependency needed.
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
import * as Utils from '../../utils.js';
import * as CastV2 from './castv2.js';
import * as Mdns from './mdns.js';

const HEARTBEAT_INTERVAL = 5; /* seconds */
const HEARTBEAT_TIMEOUT = 20; /* seconds without any message from the device */
const RECONNECT_MIN = 5; /* seconds */
const RECONNECT_MAX = 300; /* seconds */

const SERVICE_TYPE = '_googlecast._tcp.local';
const DISCOVERY_TIME = 3000; /* ms */
const DISCOVERY_POLL = 50; /* ms */

/* setsockopt() constants of Linux */
const IPPROTO_IP = 0;
const IP_MULTICAST_IF = 32;

/**
 * Finds cast devices with its own multicast DNS queries, so neither
 * avahi daemon nor avahi-browse is needed. The query is sent from
 * a random port; responders answer such (legacy unicast) query directly
 * to that port, so port 5353 does not need to be free.
 *
 * The query is sent on every local network: the default route may lead
 * to a VPN, where the cast devices are not.
 *
 * @class DiscoveryGoogleCast
 */
export const DiscoveryGoogleCast = GObject.registerClass({
    GTypeName: 'SmartHomeDiscoveryGoogleCast',
    Signals: {
        'discoverFinished': {},
    }
}, class DiscoveryGoogleCast extends GObject.Object {
    _init(props={}) {
        super._init(props);
        /* id -> {id, ip, port, name, model} */
        this.discoveredDevices = {};
        this._sockets = [];
        this._timer = null;
        this._cancellable = null;
    }

    discover() {
        if (this._cancellable) {
            return;
        }

        this._collector = new Mdns.ServiceCollector(SERVICE_TYPE);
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
                Utils.logDebug(`Google Cast discovery can not list local addresses: ${e.message}`);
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
                Utils.logDebug(`Google Cast discovery skips ${address}: ${e.message}`);
            }
        }

        if (this._sockets.length === 0) {
            Utils.logError('Google Cast discovery failed: no socket could be opened.');
            this._finish();
            return;
        }

        this._query([[SERVICE_TYPE, Mdns.TYPE_PTR]]);

        let elapsed = 0;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DISCOVERY_POLL, () => {
            elapsed += DISCOVERY_POLL;
            this._receive();

            /* repeat the query, a single UDP datagram may get lost */
            if (elapsed === 1000 || elapsed === 2000) {
                this._query([[SERVICE_TYPE, Mdns.TYPE_PTR]]);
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
                Utils.logDebug(`Google Cast discovery query failed: ${e.message}`);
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
                    Utils.logDebug(`Google Cast discovery receive failed: ${e.message}`);
                }
                return;
            }

            try {
                this._collector.addRecords(Mdns.parseMessage(bytes.toArray()));
            } catch (e) {
                Utils.logDebug(`Google Cast discovery ignored a malformed response: ${e.message}`);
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
            this.discoveredDevices = CastV2.collectServices(this._collector.services());
        }

        Utils.logDebug(`Google Cast discovered: ${JSON.stringify(this.discoveredDevices)}`);
        this.emit('discoverFinished');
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
})

/* monotonic time in seconds, the media position is computed from it */
const now = () => GLib.get_monotonic_time() / 1000000;

/**
 * One Google Cast device (or speaker group) with a persistent connection.
 * The device pushes its status on every change, so 'status' is emitted
 * without polling.
 *
 * @class CastDevice
 */
export const CastDevice = GObject.registerClass({
    GTypeName: 'SmartHomeGoogleCastApi',
    Properties: {
        "id": GObject.ParamSpec.string("id", "id", "id", GObject.ParamFlags.READWRITE, null),
        "ip": GObject.ParamSpec.string("ip", "ip", "ip", GObject.ParamFlags.READWRITE, null),
        "port": GObject.ParamSpec.int("port", "port", "port", GObject.ParamFlags.READWRITE, 1, 65535, CastV2.DEFAULT_PORT),
    },
    Signals: {
        'connected': {},
        'status': {},
        'connection-problem': {},
    }
}, class CastDevice extends GObject.Object {
    _init(props={}) {
        this._port = CastV2.DEFAULT_PORT;

        super._init(props);

        this._timeout = Utils.GOOGLECAST_DEFAULT_TIMEOUT;
        this._autoReconnect = false;
        this._reconnectDelay = RECONNECT_MIN;
        this._reconnectTimer = null;
        this._connectTimer = null;
        this._heartbeatTimer = null;
        this._generation = 0;
        this._requestId = 0;

        this._resetConnectionState();
        this._resetDeviceState();
    }

    set id(value) {
        this._id = value;
    }

    get id() {
        return this._id;
    }

    set ip(value) {
        this._ip = value;
    }

    get ip() {
        return this._ip;
    }

    set port(value) {
        this._port = value;
    }

    get port() {
        return this._port;
    }

    setConnectionTimeout(value) {
        this._timeout = value;
    }

    isConnected() {
        return this._connected;
    }

    /**
     * True once the device reported its status at least once
     * on the current connection.
     *
     * @method isReady
     * @return {Boolean}
     */
    isReady() {
        return this._connected && this._statusReceived;
    }

    _resetConnectionState() {
        this._client = null;
        this._clientSignal = null;
        this._tlsConnection = null;
        this._tlsSignal = null;
        this._connection = null;
        this._input = null;
        this._output = null;
        this._cancellable = null;
        this._connecting = false;
        this._connected = false;
        this._statusReceived = false;
        this._writing = false;
        this._writeQueue = [];
        this._reader = new CastV2.FrameReader();
        this._lastSeen = 0;
        this._transportId = null;
    }

    _resetDeviceState() {
        this.receiver = CastV2.parseReceiverStatus(null);
        this.media = null;
        /* cast UUIDs of the devices of a speaker group, a regular device lists itself */
        this.groupMembers = [];
    }

    _removeTimer(name) {
        if (this[name]) {
            GLib.Source.remove(this[name]);
            this[name] = null;
        }
    }

    /**
     * Opens the connection. Lost connection or a failed attempt are retried
     * with increasing delay until disconnectDevice() is called.
     *
     * @method connectDevice
     */
    connectDevice() {
        this._autoReconnect = true;
        this._removeTimer('_reconnectTimer');

        if (this._connecting || this._connection) {
            return;
        }

        Utils.logDebug(`Google Cast ${this._ip}:${this._port} connecting.`);

        this._generation++;
        let generation = this._generation;

        this._connecting = true;
        this._cancellable = new Gio.Cancellable();
        let cancellable = this._cancellable;

        this._client = new Gio.SocketClient({tls: true});

        /*
         * Gio.SocketClient.connect() shadows GObject's connect(),
         * the receiver uses a self-signed certificate.
         */
        this._clientSignal = GObject.Object.prototype.connect.call(
            this._client,
            'event',
            (client, event, connectable, connection) => {
                if (event === Gio.SocketClientEvent.TLS_HANDSHAKING) {
                    this._tlsConnection = connection;
                    this._tlsSignal = connection.connect('accept-certificate', () => true);
                }
            }
        );

        this._connectTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, this._timeout, () => {
            this._connectTimer = null;
            cancellable.cancel();
            return GLib.SOURCE_REMOVE;
        });

        this._client.connect_to_host_async(
            this._ip,
            this._port,
            cancellable,
            (client, res) => {
                if (generation !== this._generation) {
                    return;
                }

                this._removeTimer('_connectTimer');

                let connection;
                try {
                    connection = client.connect_to_host_finish(res);
                } catch (e) {
                    Utils.logDebug(`Google Cast ${this._ip}:${this._port} failed to connect: ${e.message}`);
                    this._closed();
                    return;
                }

                this._onConnected(connection);
            }
        );
    }

    _onConnected(connection) {
        this._connection = connection;
        this._input = connection.get_input_stream();
        this._output = connection.get_output_stream();
        this._connecting = false;
        this._connected = true;
        this._lastSeen = GLib.get_monotonic_time();
        this._reconnectDelay = RECONNECT_MIN;

        Utils.logDebug(`Google Cast ${this._ip}:${this._port} connected.`);

        this._read();

        this._sendConnect(CastV2.RECEIVER_ID);
        this.requestStatus();
        this._requestMultizoneStatus();

        this._heartbeatTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, HEARTBEAT_INTERVAL, () => {
            let silent = (GLib.get_monotonic_time() - this._lastSeen) / 1000000;
            if (silent > HEARTBEAT_TIMEOUT) {
                Utils.logDebug(`Google Cast ${this._ip}:${this._port} heartbeat timeout.`);
                this._heartbeatTimer = null;
                this._closed();
                return GLib.SOURCE_REMOVE;
            }

            this._send(CastV2.NS_HEARTBEAT, CastV2.RECEIVER_ID, {'type': 'PING'});
            return GLib.SOURCE_CONTINUE;
        });

        this.emit('connected');
    }

    /**
     * Closes the connection for good (no reconnecting).
     *
     * @method disconnectDevice
     */
    disconnectDevice() {
        this._autoReconnect = false;
        this._removeTimer('_reconnectTimer');

        /* closing the TLS connection is enough, the receiver drops the virtual connections */
        this._teardown();
    }

    /**
     * Closes the connection and opens it again right away.
     *
     * @method reconnect
     */
    reconnect() {
        this._teardown();
        this._resetDeviceState();
        this.connectDevice();
    }

    _teardown() {
        this._generation++;

        this._removeTimer('_connectTimer');
        this._removeTimer('_heartbeatTimer');

        if (this._cancellable) {
            this._cancellable.cancel();
        }

        if (this._tlsSignal) {
            this._tlsConnection.disconnect(this._tlsSignal);
        }

        if (this._clientSignal) {
            GObject.Object.prototype.disconnect.call(this._client, this._clientSignal);
        }

        if (this._connection) {
            this._connection.close_async(GLib.PRIORITY_DEFAULT, null, (conn, res) => {
                try {
                    conn.close_finish(res);
                } catch {
                    /* the connection is gone anyway */
                }
            });
        }

        this._resetConnectionState();
    }

    /**
     * Connection lost or failed to open.
     *
     * @method _closed
     * @private
     */
    _closed() {
        let wasConnected = this._connected;

        this._teardown();
        this._resetDeviceState();

        if (wasConnected) {
            Utils.logDebug(`Google Cast ${this._ip}:${this._port} connection lost.`);
            this.emit('connection-problem');
        }

        if (this._autoReconnect && ! this._reconnectTimer) {
            let delay = this._reconnectDelay;
            this._reconnectDelay = Math.min(this._reconnectDelay * 2, RECONNECT_MAX);

            this._reconnectTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delay, () => {
                this._reconnectTimer = null;
                this.connectDevice();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _read() {
        let generation = this._generation;

        this._input.read_bytes_async(8192, GLib.PRIORITY_DEFAULT, this._cancellable, (stream, res) => {
            if (generation !== this._generation) {
                return;
            }

            let bytes;
            try {
                bytes = stream.read_bytes_finish(res);
            } catch (e) {
                Utils.logDebug(`Google Cast ${this._ip}:${this._port} read failed: ${e.message}`);
                this._closed();
                return;
            }

            if (bytes.get_size() === 0) {
                this._closed();
                return;
            }

            let messages;
            try {
                messages = this._reader.push(bytes.toArray());
            } catch (e) {
                Utils.logError(`Google Cast ${this._ip}:${this._port} protocol error: ${e.message}`);
                this._closed();
                return;
            }

            this._lastSeen = GLib.get_monotonic_time();

            for (let msg of messages) {
                try {
                    this._handleMessage(msg);
                } catch (e) {
                    Utils.logError(`Google Cast ${this._ip}:${this._port} failed to handle message: ${e}\n${e.stack}`);
                }

                if (generation !== this._generation) {
                    return;
                }
            }

            this._read();
        });
    }

    _send(namespace, destination, payload) {
        if (! this._output) {
            return;
        }

        Utils.logDebug(`Google Cast ${this._ip}:${this._port} send ${namespace} to ${destination}: ${JSON.stringify(payload)}`);

        this._writeQueue.push(CastV2.encodeMessage({
            source: CastV2.SENDER_ID,
            destination: destination,
            namespace: namespace,
            payload: payload
        }));

        this._flush();
    }

    /**
     * Writes queued messages one by one, a stream allows
     * only one pending operation.
     *
     * @method _flush
     * @private
     */
    _flush() {
        if (this._writing || this._writeQueue.length === 0 || ! this._output) {
            return;
        }

        let generation = this._generation;
        let data = this._writeQueue[0];
        this._writing = true;

        this._output.write_bytes_async(new GLib.Bytes(data), GLib.PRIORITY_DEFAULT, this._cancellable, (stream, res) => {
            if (generation !== this._generation) {
                return;
            }

            this._writing = false;

            let written;
            try {
                written = stream.write_bytes_finish(res);
            } catch (e) {
                Utils.logDebug(`Google Cast ${this._ip}:${this._port} write failed: ${e.message}`);
                this._closed();
                return;
            }

            if (written < data.length) {
                this._writeQueue[0] = data.subarray(written);
            } else {
                this._writeQueue.shift();
            }

            this._flush();
        });
    }

    _nextRequestId() {
        this._requestId = (this._requestId % 1000000) + 1;
        return this._requestId;
    }

    _sendConnect(destination) {
        this._send(CastV2.NS_CONNECTION, destination, {
            'type': 'CONNECT',
            'origin': {},
            'userAgent': 'GNOME Smart Home'
        });
    }

    _handleMessage(msg) {
        if (msg.payloadType !== CastV2.PAYLOAD_STRING || msg.payloadUtf8 === null) {
            return;
        }

        let payload;
        try {
            payload = JSON.parse(msg.payloadUtf8);
        } catch {
            return;
        }

        switch (msg.namespace) {
            case CastV2.NS_HEARTBEAT:
                if (payload['type'] === 'PING') {
                    this._send(CastV2.NS_HEARTBEAT, msg.source, {'type': 'PONG'});
                }
                break;

            case CastV2.NS_CONNECTION:
                if (payload['type'] !== 'CLOSE') {
                    break;
                }

                if (msg.source === CastV2.RECEIVER_ID) {
                    this._closed();
                } else if (msg.source === this._transportId) {
                    this._transportId = null;
                    this.media = null;
                    this.emit('status');
                }
                break;

            case CastV2.NS_RECEIVER:
                if (payload['type'] === 'RECEIVER_STATUS') {
                    this._receiverStatus(payload['status']);
                }
                break;

            case CastV2.NS_MULTIZONE:
                if (payload['type'] === 'MULTIZONE_STATUS') {
                    this.groupMembers = CastV2.parseMultizoneStatus(payload['status']);
                } else if (['DEVICE_ADDED', 'DEVICE_REMOVED'].includes(payload['type'])) {
                    this._requestMultizoneStatus();
                }
                break;

            case CastV2.NS_MEDIA:
                if (payload['type'] === 'MEDIA_STATUS') {
                    this.media = CastV2.parseMediaStatus(payload['status'], this.media, now());
                    this.emit('status');
                }
                break;

            default:
                break;
        }
    }

    _receiverStatus(status) {
        Utils.logDebug(`Google Cast ${this._ip}:${this._port} receiver status: ${JSON.stringify(status)}`);

        this.receiver = CastV2.parseReceiverStatus(status, this.receiver);
        this._statusReceived = true;

        let app = this.receiver.app;
        if (app && app.hasMedia && app.transportId) {
            if (app.transportId !== this._transportId) {
                this._transportId = app.transportId;
                this.media = null;
                this._sendConnect(this._transportId);
                this._requestMediaStatus();
            }
        } else {
            this._transportId = null;
            this.media = null;
        }

        this.emit('status');
    }

    _requestMultizoneStatus() {
        this._send(CastV2.NS_MULTIZONE, CastV2.RECEIVER_ID, {
            'type': 'GET_STATUS',
            'requestId': this._nextRequestId()
        });
    }

    _requestMediaStatus() {
        if (! this._transportId) {
            return;
        }

        this._send(CastV2.NS_MEDIA, this._transportId, {
            'type': 'GET_STATUS',
            'requestId': this._nextRequestId()
        });
    }

    /**
     * Asks the device for its current status. The answer
     * comes as the 'status' signal.
     *
     * @method requestStatus
     */
    requestStatus() {
        this._send(CastV2.NS_RECEIVER, CastV2.RECEIVER_ID, {
            'type': 'GET_STATUS',
            'requestId': this._nextRequestId()
        });

        this._requestMediaStatus();
    }

    _mediaCommand(type) {
        if (! this._transportId || ! this.media) {
            return false;
        }

        this._send(CastV2.NS_MEDIA, this._transportId, {
            'type': type,
            'mediaSessionId': this.media.mediaSessionId,
            'requestId': this._nextRequestId()
        });

        return true;
    }

    play() {
        return this._mediaCommand('PLAY');
    }

    pause() {
        return this._mediaCommand('PAUSE');
    }

    /**
     * Pauses playing media, plays paused media.
     *
     * @method playPause
     */
    playPause() {
        return CastV2.isPlaying(this.media) ? this.pause() : this.play();
    }

    _queueJump(jump) {
        if (! this._transportId || ! this.media) {
            return false;
        }

        this._send(CastV2.NS_MEDIA, this._transportId, {
            'type': 'QUEUE_UPDATE',
            'mediaSessionId': this.media.mediaSessionId,
            'jump': jump,
            'requestId': this._nextRequestId()
        });

        return true;
    }

    next() {
        return this._queueJump(1);
    }

    /**
     * @method seek
     * @param {Number} position seconds from the start
     * @return {Boolean} sent
     */
    seek(position) {
        if (! this._transportId || ! CastV2.seekable(this.media)) {
            return false;
        }

        position = Math.min(this.media.duration, Math.max(0, Number(position) || 0));

        this._send(CastV2.NS_MEDIA, this._transportId, {
            'type': 'SEEK',
            'mediaSessionId': this.media.mediaSessionId,
            'currentTime': position,
            'requestId': this._nextRequestId()
        });

        /* the device confirms with a status later, show the new position now */
        this.media = {...this.media, currentTime: position, updated: now()};

        return true;
    }

    previous() {
        return this._queueJump(-1);
    }

    /**
     * @method setVolume
     * @param {Number} level 0..1
     */
    setVolume(level) {
        if (this.receiver.fixedVolume) {
            return;
        }

        level = Math.min(1, Math.max(0, Number(level) || 0));

        this._send(CastV2.NS_RECEIVER, CastV2.RECEIVER_ID, {
            'type': 'SET_VOLUME',
            'volume': {'level': level},
            'requestId': this._nextRequestId()
        });
    }

    /**
     * @method setMuted
     * @param {Boolean} muted
     */
    setMuted(muted) {
        this._send(CastV2.NS_RECEIVER, CastV2.RECEIVER_ID, {
            'type': 'SET_VOLUME',
            'volume': {'muted': !!muted},
            'requestId': this._nextRequestId()
        });
    }

    clear() {
        this.disconnectDevice();
    }
})
