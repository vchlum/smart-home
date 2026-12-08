'use strict';

/**
 * extension smart-home
 * Google Cast (CASTV2) protocol primitives without any dependency.
 * No gi:// imports here so the module can be tested under node.
 *
 * Wire format: every message is a 4-byte big-endian length followed by
 * a protobuf encoded CastMessage:
 *
 *   message CastMessage {
 *     required ProtocolVersion protocol_version = 1; // CASTV2_1_0 = 0
 *     required string source_id = 2;
 *     required string destination_id = 3;
 *     required string namespace = 4;
 *     required PayloadType payload_type = 5;          // STRING = 0, BINARY = 1
 *     optional string payload_utf8 = 6;
 *     optional bytes payload_binary = 7;
 *   }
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

export const DEFAULT_PORT = 8009;
export const MAX_MESSAGE_SIZE = 64 * 1024;

export const NS_CONNECTION = 'urn:x-cast:com.google.cast.tp.connection';
export const NS_HEARTBEAT = 'urn:x-cast:com.google.cast.tp.heartbeat';
export const NS_RECEIVER = 'urn:x-cast:com.google.cast.receiver';
export const NS_MEDIA = 'urn:x-cast:com.google.cast.media';
export const NS_MULTIZONE = 'urn:x-cast:com.google.cast.multizone';

export const SENDER_ID = 'sender-0';
export const RECEIVER_ID = 'receiver-0';

/* bits of 'supportedMediaCommands' in MEDIA_STATUS */
export const COMMAND_SEEK = 2;
export const COMMAND_QUEUE_NEXT = 64;
export const COMMAND_QUEUE_PREV = 128;

export const PAYLOAD_STRING = 0;
export const PAYLOAD_BINARY = 1;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function writeVarint(out, value) {
    while (value > 0x7f) {
        out.push((value & 0x7f) | 0x80);
        value = Math.floor(value / 128);
    }
    out.push(value);
}

function writeVarintField(out, field, value) {
    writeVarint(out, (field << 3) | 0);
    writeVarint(out, value);
}

function writeBytesField(out, field, bytes) {
    writeVarint(out, (field << 3) | 2);
    writeVarint(out, bytes.length);
    for (let i = 0; i < bytes.length; i++) {
        out.push(bytes[i]);
    }
}

function readVarint(bytes, pos) {
    let value = 0;
    let multiplier = 1;

    for (let i = 0; i < 10; i++) {
        if (pos >= bytes.length) {
            throw new Error('truncated varint');
        }

        let b = bytes[pos++];
        value += (b & 0x7f) * multiplier;
        if ((b & 0x80) === 0) {
            return [value, pos];
        }
        multiplier *= 128;
    }

    throw new Error('varint too long');
}

/**
 * Encodes one CastMessage including the 4-byte length prefix.
 *
 * @method encodeMessage
 * @param {Object} msg {source, destination, namespace, payload}
 *        payload is an object (sent as JSON) or a string
 * @return {Uint8Array}
 */
export function encodeMessage(msg) {
    let body = [];
    let payload = typeof msg.payload === 'string' ? msg.payload : JSON.stringify(msg.payload);

    writeVarintField(body, 1, 0);
    writeBytesField(body, 2, encoder.encode(msg.source ?? SENDER_ID));
    writeBytesField(body, 3, encoder.encode(msg.destination ?? RECEIVER_ID));
    writeBytesField(body, 4, encoder.encode(msg.namespace));
    writeVarintField(body, 5, PAYLOAD_STRING);
    writeBytesField(body, 6, encoder.encode(payload));

    let out = new Uint8Array(4 + body.length);
    let len = body.length;
    out[0] = (len >>> 24) & 0xff;
    out[1] = (len >>> 16) & 0xff;
    out[2] = (len >>> 8) & 0xff;
    out[3] = len & 0xff;
    out.set(body, 4);

    return out;
}

/**
 * Decodes the protobuf part of a CastMessage (without length prefix).
 *
 * @method decodeMessage
 * @param {Uint8Array} bytes
 * @return {Object} {protocolVersion, source, destination, namespace,
 *                   payloadType, payloadUtf8, payloadBinary}
 */
export function decodeMessage(bytes) {
    let msg = {
        protocolVersion: 0,
        source: '',
        destination: '',
        namespace: '',
        payloadType: PAYLOAD_STRING,
        payloadUtf8: null,
        payloadBinary: null,
    };

    let pos = 0;
    while (pos < bytes.length) {
        let tag;
        [tag, pos] = readVarint(bytes, pos);
        let field = Math.floor(tag / 8);
        let wireType = tag & 0x7;

        switch (wireType) {
            case 0: {
                let value;
                [value, pos] = readVarint(bytes, pos);
                if (field === 1) {
                    msg.protocolVersion = value;
                } else if (field === 5) {
                    msg.payloadType = value;
                }
                break;
            }

            case 2: {
                let len;
                [len, pos] = readVarint(bytes, pos);
                if (pos + len > bytes.length) {
                    throw new Error('truncated field');
                }
                let chunk = bytes.subarray(pos, pos + len);
                pos += len;

                switch (field) {
                    case 2: msg.source = decoder.decode(chunk); break;
                    case 3: msg.destination = decoder.decode(chunk); break;
                    case 4: msg.namespace = decoder.decode(chunk); break;
                    case 6: msg.payloadUtf8 = decoder.decode(chunk); break;
                    case 7: msg.payloadBinary = chunk.slice(); break;
                    default: break;
                }
                break;
            }

            case 1:
                pos += 8;
                break;

            case 5:
                pos += 4;
                break;

            default:
                throw new Error(`unsupported wire type ${wireType}`);
        }
    }

    if (pos > bytes.length) {
        throw new Error('truncated message');
    }

    return msg;
}

/**
 * Splits the incoming TCP stream into CastMessages.
 *
 * @class FrameReader
 */
export class FrameReader {
    constructor() {
        this._buffer = new Uint8Array(0);
    }

    /**
     * Appends received bytes and returns all complete messages.
     * Throws on a malformed stream; the connection should be closed then.
     *
     * @method push
     * @param {Uint8Array} chunk
     * @return {Array} decoded messages
     */
    push(chunk) {
        let merged = new Uint8Array(this._buffer.length + chunk.length);
        merged.set(this._buffer, 0);
        merged.set(chunk, this._buffer.length);

        let messages = [];
        let pos = 0;

        while (merged.length - pos >= 4) {
            let len = ((merged[pos] << 24) >>> 0) +
                (merged[pos + 1] << 16) +
                (merged[pos + 2] << 8) +
                merged[pos + 3];

            if (len > MAX_MESSAGE_SIZE) {
                throw new Error(`message too large: ${len}`);
            }

            if (merged.length - pos - 4 < len) {
                break;
            }

            messages.push(decodeMessage(merged.subarray(pos + 4, pos + 4 + len)));
            pos += 4 + len;
        }

        this._buffer = merged.slice(pos);

        return messages;
    }
}

/**
 * Turns the discovered services into cast devices keyed by the cast UUID.
 * The same device may be resolved more than once (per interface).
 * A speaker group runs on the same IP address as one of its members,
 * but on its own port, so a device is identified by IP address and port.
 *
 * @method collectServices
 * @param {Array} services [{ip, port, hostname, txt}, ...], txt is an object
 * @return {Object} id -> {id, ip, port, name, model}
 */
export function collectServices(services) {
    let devices = {};

    for (let service of services ?? []) {
        let txt = service['txt'] ?? {};
        let port = Number(service['port']) || DEFAULT_PORT;
        let id = txt['id'] || fallbackId(service['ip'], port);

        if (devices[id]) {
            continue;
        }

        devices[id] = {
            'id': id,
            'ip': service['ip'],
            'port': port,
            'name': txt['fn'] || service['hostname'] || service['ip'],
            'model': txt['md'] || '',
        };
    }

    return devices;
}

/**
 * Device ID used if the cast UUID is unknown (added manually without mDNS).
 *
 * @method fallbackId
 * @param {String} ip
 * @param {Number} port
 * @return {String}
 */
export function fallbackId(ip, port = DEFAULT_PORT) {
    return `cast-${ip}-${port}`;
}

/**
 * Picks what matters from RECEIVER_STATUS.
 * The idle screen (backdrop) is not reported as a running application.
 *
 * @method parseReceiverStatus
 * @param {Object} status the 'status' member of RECEIVER_STATUS payload
 * @param {Object} previous the previous result, used if volume is missing
 * @return {Object} {volume, muted, fixedVolume, app}
 */
export function parseReceiverStatus(status, previous = null) {
    let result = {
        volume: previous?.volume ?? 0,
        muted: previous?.muted ?? false,
        fixedVolume: previous?.fixedVolume ?? false,
        app: null,
    };

    if (! status) {
        return result;
    }

    let volume = status['volume'];
    if (volume) {
        if (typeof volume['level'] === 'number') {
            result.volume = Math.min(1, Math.max(0, volume['level']));
        }
        if (typeof volume['muted'] === 'boolean') {
            result.muted = volume['muted'];
        }
        if (volume['controlType'] !== undefined) {
            result.fixedVolume = volume['controlType'] === 'fixed';
        }
    }

    for (let app of status['applications'] ?? []) {
        if (app['isIdleScreen']) {
            continue;
        }

        let namespaces = (app['namespaces'] ?? []).map(n => n['name']);

        result.app = {
            appId: app['appId'] ?? '',
            displayName: app['displayName'] ?? '',
            statusText: app['statusText'] ?? '',
            sessionId: app['sessionId'] ?? '',
            transportId: app['transportId'] ?? '',
            hasMedia: namespaces.includes(NS_MEDIA),
        };
        break;
    }

    return result;
}

/**
 * Picks what matters from MEDIA_STATUS. Updates do not need to carry the
 * media information again, so title and artist are kept from the previous
 * status of the same media session.
 *
 * @method parseMediaStatus
 * @param {Array} status the 'status' member of MEDIA_STATUS payload
 * @param {Object} previous the previous result
 * @return {Object} {mediaSessionId, playerState, title, artist,
 *                   supportedMediaCommands} or null if idle;
 *                   supportedMediaCommands is null if not reported
 */
export function parseMediaStatus(status, previous = null, now = 0) {
    if (! Array.isArray(status) || status.length === 0) {
        return null;
    }

    let s = status[0];
    let playerState = s['playerState'] ?? 'IDLE';

    if (playerState === 'IDLE' && s['idleReason'] !== undefined) {
        return null;
    }

    let sameSession = previous && previous.mediaSessionId === s['mediaSessionId'];
    let metadata = s['media']?.['metadata'];

    let title = metadata?.['title'] ?? (sameSession ? previous.title : '');
    let artist = metadata?.['artist'] ??
        metadata?.['albumArtist'] ??
        metadata?.['seriesTitle'] ??
        metadata?.['subtitle'] ??
        (sameSession ? previous.artist : '');

    let commands = s['supportedMediaCommands'] ??
        (sameSession ? previous.supportedMediaCommands : null);

    /* a live stream has no duration */
    let duration = s['media']?.['duration'];
    if (typeof duration !== 'number') {
        duration = sameSession ? previous.duration : null;
    }

    let currentTime = s['currentTime'];
    if (typeof currentTime !== 'number') {
        currentTime = sameSession ? mediaPosition(previous, now) : null;
    }

    let playbackRate = s['playbackRate'];
    if (typeof playbackRate !== 'number' || playbackRate <= 0) {
        playbackRate = 1;
    }

    return {
        mediaSessionId: s['mediaSessionId'],
        playerState: playerState,
        title: title ?? '',
        artist: artist ?? '',
        supportedMediaCommands: typeof commands === 'number' ? commands : null,
        duration: duration > 0 ? duration : null,
        currentTime: currentTime,
        playbackRate: playbackRate,
        updated: now,
    };
}

/**
 * Position in the media now: the device reports it only on a change,
 * while playing it moves on with the time.
 *
 * @method mediaPosition
 * @param {Object} media result of parseMediaStatus
 * @param {Number} now monotonic time in seconds
 * @return {Number|null} seconds
 */
export function mediaPosition(media, now) {
    if (! media || typeof media.currentTime !== 'number') {
        return null;
    }

    let position = media.currentTime;
    if (media.playerState === 'PLAYING') {
        position += Math.max(0, now - media.updated) * media.playbackRate;
    }

    position = Math.max(0, position);
    return media.duration ? Math.min(position, media.duration) : position;
}

/**
 * The media can be sought: known length and the device allows it.
 *
 * @method seekable
 * @param {Object} media result of parseMediaStatus
 * @return {Boolean}
 */
export function seekable(media) {
    return !! media?.duration && typeof media.currentTime === 'number' &&
        supports(media, COMMAND_SEEK);
}

/**
 * Cast UUID as advertised in mDNS: lower case, no dashes.
 *
 * @method normalizeId
 * @param {String} id
 * @return {String}
 */
export function normalizeId(id) {
    return String(id ?? '').replace(/-/g, '').toLowerCase();
}

/**
 * Devices of a speaker group from MULTIZONE_STATUS. A regular device
 * lists only itself.
 *
 * @method parseMultizoneStatus
 * @param {Object} status the 'status' member of MULTIZONE_STATUS payload
 * @return {Array} normalized cast UUIDs
 */
export function parseMultizoneStatus(status) {
    return (status?.['devices'] ?? [])
        .map(d => normalizeId(d['deviceId']))
        .filter(id => id.length > 0);
}

/**
 * Returns true if the media is playing (or about to play).
 *
 * @method isPlaying
 * @param {Object} media result of parseMediaStatus
 * @return {Boolean}
 */
export function isPlaying(media) {
    return !! media && ['PLAYING', 'BUFFERING'].includes(media.playerState);
}

/**
 * Returns false only if the media tells it does not support the command.
 *
 * @method supports
 * @param {Object} media result of parseMediaStatus
 * @param {Number} command COMMAND_*
 * @return {Boolean}
 */
export function supports(media, command) {
    if (! media) {
        return false;
    }

    if (media.supportedMediaCommands === null || media.supportedMediaCommands === undefined) {
        return true;
    }

    return (media.supportedMediaCommands & command) !== 0;
}

/**
 * Short human readable description of what the device is doing.
 *
 * @method describe
 * @param {Object} app parseReceiverStatus().app
 * @param {Object} media result of parseMediaStatus
 * @return {String} empty if nothing runs
 */
export function describe(app, media) {
    if (! app) {
        return '';
    }

    let parts = [];
    if (media && media.title) {
        parts.push(media.title);
        if (media.artist) {
            parts.push(media.artist);
        }
    }

    if (parts.length === 0) {
        return app.statusText || app.displayName;
    }

    let text = parts.join(' – ');
    if (app.displayName) {
        text = `${app.displayName}: ${text}`;
    }

    return text;
}

/* longest text of what plays in a room, the menu is narrow */
const SUMMARY_LENGTH = 40;

/**
 * One line for a room of several devices. Only playing devices count
 * unless nothing plays. Different songs: the one playing on the most
 * devices first and the number of the others.
 *
 * @method summarize
 * @param {Array} entries [{label, playing}, ...]
 * @return {String}
 */
export function summarize(entries) {
    let labelled = entries.filter(e => e.label);
    let playing = labelled.filter(e => e.playing);
    let counts = new Map();

    for (let e of playing.length > 0 ? playing : labelled) {
        counts.set(e.label, (counts.get(e.label) ?? 0) + 1);
    }

    if (counts.size === 0) {
        return '';
    }

    let [first] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    first = truncate(first, SUMMARY_LENGTH);

    return counts.size > 1 ? `${first} (+${counts.size - 1})` : first;
}

/**
 * Shortens a text to at most the length (in characters, not UTF-16 units),
 * the cut is marked by an ellipsis.
 *
 * @method truncate
 * @param {String} text
 * @param {Number} length
 * @return {String}
 */
export function truncate(text, length) {
    let chars = Array.from(text);
    if (chars.length <= length) {
        return text;
    }

    return `${chars.slice(0, length - 1).join('').trimEnd()}…`;
}
