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
import * as MdnsDiscovery from '../../mdns-discovery.js';

const HEARTBEAT_INTERVAL = 5; /* seconds */
const HEARTBEAT_TIMEOUT = 20; /* seconds without any message from the device */
const RECONNECT_MIN = 5; /* seconds */
const RECONNECT_MAX = 300; /* seconds */

/**
 * Finds cast devices via mDNS.
 *
 * @class DiscoveryGoogleCast
 */
export const DiscoveryGoogleCast = GObject.registerClass({
    GTypeName: 'SmartHomeDiscoveryGoogleCast',
}, class DiscoveryGoogleCast extends MdnsDiscovery.DeviceDiscovery {
    _init(props={}) {
        super._init('_googlecast._tcp.local', props);
    }

    /**
     * Fills discoveredDevices: id -> {id, ip, port, name, model}.
     *
     * @method _discover
     * @private
     */
    async _discover() {
        this.discoveredDevices = CastV2.collectServices(await this._browse());
    }
});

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

    /**
     * Opens the connection. Lost connection or a failed attempt are retried
     * with increasing delay until disconnectDevice() is called.
     *
     * @method connectDevice
     */
    connectDevice() {
        this._autoReconnect = true;

        if (this._reconnectTimer) {
            GLib.Source.remove(this._reconnectTimer);
            this._reconnectTimer = null;
        }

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

                if (this._connectTimer) {
                    GLib.Source.remove(this._connectTimer);
                    this._connectTimer = null;
                }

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

        if (this._connectTimer) {
            GLib.Source.remove(this._connectTimer);
            this._connectTimer = null;
        }

        if (this._heartbeatTimer) {
            GLib.Source.remove(this._heartbeatTimer);
            this._heartbeatTimer = null;
        }

        if (this._reconnectTimer) {
            GLib.Source.remove(this._reconnectTimer);
            this._reconnectTimer = null;
        }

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

        if (this._connectTimer) {
            GLib.Source.remove(this._connectTimer);
            this._connectTimer = null;
        }

        if (this._heartbeatTimer) {
            GLib.Source.remove(this._heartbeatTimer);
            this._heartbeatTimer = null;
        }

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
            'volume': {'muted': !! muted},
            'requestId': this._nextRequestId()
        });
    }

    clear() {
        this.disconnectDevice();
    }
});
