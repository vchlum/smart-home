'use strict';

/**
 * extension smart-home
 * Minimal multicast DNS (RFC 6762) / DNS-SD (RFC 6763) message handling
 * for discovering services without avahi. No gi:// imports here so the
 * module can be tested under node.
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

export const MDNS_ADDRESS = '224.0.0.251';
export const MDNS_PORT = 5353;

export const TYPE_A = 1;
export const TYPE_PTR = 12;
export const TYPE_TXT = 16;
export const TYPE_SRV = 33;

const CLASS_IN = 1;
const UNICAST_RESPONSE = 0x8000;
const MAX_POINTERS = 64;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Builds an mDNS query asking for unicast responses.
 *
 * @method buildQuery
 * @param {Array} questions [[name, type], ...]
 * @return {Uint8Array}
 */
export function buildQuery(questions) {
    let out = [0, 0, 0, 0, (questions.length >> 8) & 0xff, questions.length & 0xff, 0, 0, 0, 0, 0, 0];

    for (let [name, type] of questions) {
        for (let label of name.split('.').filter(l => l.length > 0)) {
            let bytes = encoder.encode(label);
            if (bytes.length > 63) {
                throw new Error(`label too long: ${label}`);
            }
            out.push(bytes.length, ...bytes);
        }
        out.push(0);

        let qclass = CLASS_IN | UNICAST_RESPONSE;
        out.push((type >> 8) & 0xff, type & 0xff, (qclass >> 8) & 0xff, qclass & 0xff);
    }

    return new Uint8Array(out);
}

function readName(bytes, pos) {
    let labels = [];
    let end = -1;
    let jumps = 0;

    while (true) {
        if (pos >= bytes.length) {
            throw new Error('truncated name');
        }

        let len = bytes[pos];

        if ((len & 0xc0) === 0xc0) {
            if (pos + 1 >= bytes.length) {
                throw new Error('truncated pointer');
            }
            if (++jumps > MAX_POINTERS) {
                throw new Error('pointer loop');
            }
            if (end < 0) {
                end = pos + 2;
            }
            pos = ((len & 0x3f) << 8) | bytes[pos + 1];
            continue;
        }

        if (len === 0) {
            pos++;
            break;
        }

        if (pos + 1 + len > bytes.length) {
            throw new Error('truncated label');
        }
        labels.push(decoder.decode(bytes.subarray(pos + 1, pos + 1 + len)));
        pos += 1 + len;
    }

    return [labels.join('.'), end < 0 ? pos : end];
}

function u16(bytes, pos) {
    return (bytes[pos] << 8) | bytes[pos + 1];
}

function parseTxtRdata(rdata) {
    let txt = {};
    let pos = 0;

    while (pos < rdata.length) {
        let len = rdata[pos];
        let entry = decoder.decode(rdata.subarray(pos + 1, pos + 1 + len));
        pos += 1 + len;

        let eq = entry.indexOf('=');
        if (eq > 0) {
            txt[entry.substring(0, eq)] = entry.substring(eq + 1);
        } else if (entry.length > 0) {
            txt[entry] = '';
        }
    }

    return txt;
}

/**
 * Parses all resource records (answers, authority and additional) of
 * a DNS message. Records of unknown types are skipped.
 *
 * @method parseMessage
 * @param {Uint8Array} bytes
 * @return {Array} [{name, type, ttl, data}, ...] where data is
 *         PTR: name, SRV: {port, target}, TXT: {key: value}, A: 'a.b.c.d'
 */
export function parseMessage(bytes) {
    if (bytes.length < 12) {
        throw new Error('truncated header');
    }

    let qdcount = u16(bytes, 4);
    let rrcount = u16(bytes, 6) + u16(bytes, 8) + u16(bytes, 10);
    let pos = 12;
    let records = [];

    for (let i = 0; i < qdcount; i++) {
        [, pos] = readName(bytes, pos);
        pos += 4;
    }

    for (let i = 0; i < rrcount; i++) {
        let name;
        [name, pos] = readName(bytes, pos);

        if (pos + 10 > bytes.length) {
            throw new Error('truncated record');
        }

        let type = u16(bytes, pos);
        let ttl = ((bytes[pos + 4] << 24) >>> 0) + (bytes[pos + 5] << 16) + (bytes[pos + 6] << 8) + bytes[pos + 7];
        let rdlength = u16(bytes, pos + 8);
        let rdstart = pos + 10;
        pos = rdstart + rdlength;

        if (pos > bytes.length) {
            throw new Error('truncated rdata');
        }

        let data;
        switch (type) {
            case TYPE_PTR:
                [data] = readName(bytes, rdstart);
                break;
            case TYPE_SRV:
                data = {port: u16(bytes, rdstart + 4), target: readName(bytes, rdstart + 6)[0]};
                break;
            case TYPE_TXT:
                data = parseTxtRdata(bytes.subarray(rdstart, pos));
                break;
            case TYPE_A:
                if (rdlength !== 4) {
                    continue;
                }
                data = Array.from(bytes.subarray(rdstart, pos)).join('.');
                break;
            default:
                continue;
        }

        records.push({name, type, ttl, data});
    }

    return records;
}

/**
 * Local IPv4 addresses (without loopback) from /proc/net/fib_trie, so
 * a query can be sent on every network, not only the default route
 * (which may lead to a VPN).
 *
 * @method parseLocalAddresses
 * @param {String} fibTrie content of /proc/net/fib_trie
 * @return {Array} ['192.168.1.10', ...]
 */
export function parseLocalAddresses(fibTrie) {
    let addresses = [];
    let last = null;

    for (let line of (fibTrie ?? '').split('\n')) {
        let ip = line.match(/[|+]-- ([0-9]{1,3}(?:\.[0-9]{1,3}){3})\s*$/);
        if (ip) {
            last = ip[1];
            continue;
        }

        if (last && /\/32 host LOCAL/.test(line) &&
            ! last.startsWith('127.') && ! addresses.includes(last)) {
            addresses.push(last);
        }
    }

    return addresses;
}

/**
 * IPv4 address as the 32-bit integer the kernel expects for
 * IP_MULTICAST_IF (network byte order in memory, read in host order).
 *
 * @method addressToInt
 * @param {String} ip
 * @return {Number}
 */
export function addressToInt(ip) {
    let buffer = new ArrayBuffer(4);
    new Uint8Array(buffer).set(ip.split('.').map(Number));
    return new Int32Array(buffer)[0];
}

const lower = (name) => name.toLowerCase();

/**
 * Collects records of one service type from any number of responses and
 * tells which follow-up queries are needed to resolve the instances.
 *
 * @class ServiceCollector
 */
export class ServiceCollector {
    /**
     * @param {String} serviceType e.g. '_googlecast._tcp.local'
     */
    constructor(serviceType) {
        this.serviceType = serviceType;
        this._instances = new Map(); /* lower name -> {name, srv, txt} */
        this._hosts = new Map(); /* lower host name -> ip */
    }

    _instance(name) {
        let key = lower(name);
        if (! this._instances.has(key)) {
            this._instances.set(key, {name: name, srv: null, txt: null});
        }
        return this._instances.get(key);
    }

    /**
     * @method addRecords
     * @param {Array} records parseMessage() result
     */
    addRecords(records) {
        /* PTRs first, so SRV/TXT in the same response find their instance */
        for (let r of records) {
            if (r.type === TYPE_PTR && lower(r.name) === lower(this.serviceType) && r.ttl > 0) {
                this._instance(r.data);
            }
        }

        for (let r of records) {
            let key = lower(r.name);
            switch (r.type) {
                case TYPE_SRV:
                    if (this._instances.has(key)) {
                        this._instances.get(key).srv = r.data;
                    }
                    break;
                case TYPE_TXT:
                    if (this._instances.has(key)) {
                        this._instances.get(key).txt = r.data;
                    }
                    break;
                case TYPE_A:
                    this._hosts.set(key, r.data);
                    break;
                default:
                    break;
            }
        }
    }

    /**
     * Questions still needed to resolve all known instances.
     *
     * @method missingQuestions
     * @return {Array} [[name, type], ...]
     */
    missingQuestions() {
        let questions = [];

        for (let inst of this._instances.values()) {
            if (! inst.srv) {
                questions.push([inst.name, TYPE_SRV]);
            }
            if (! inst.txt) {
                questions.push([inst.name, TYPE_TXT]);
            }
            if (inst.srv && ! this._hosts.has(lower(inst.srv.target))) {
                questions.push([inst.srv.target, TYPE_A]);
            }
        }

        return questions;
    }

    /**
     * Resolved services.
     *
     * @method services
     * @return {Array} [{name, hostname, ip, port, txt}, ...]
     */
    services() {
        let result = [];

        for (let inst of this._instances.values()) {
            if (! inst.srv) {
                continue;
            }

            let ip = this._hosts.get(lower(inst.srv.target));
            if (! ip) {
                continue;
            }

            result.push({
                name: inst.name,
                hostname: inst.srv.target,
                ip: ip,
                port: inst.srv.port,
                txt: inst.txt ?? {},
            });
        }

        return result;
    }
}
