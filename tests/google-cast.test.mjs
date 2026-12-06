// Google Cast CASTV2 primitives (extension/plugins/google-cast/castv2.js): protobuf framing,
// discovered services and status parsing; mDNS (mdns.js). The module has no gi:// imports, no stubs needed.
// Run: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

const CastV2 = await import('../extension/plugins/google-cast/castv2.js');
const Mdns = await import('../extension/plugins/google-cast/mdns.js');

const hex = (bytes) => Buffer.from(bytes).toString('hex');

test('encodeMessage: matches the protobuf wire format byte by byte', () => {
    const out = CastV2.encodeMessage({source: 'a', destination: 'b', namespace: 'n', payload: '{}'});

    /* len=17 | v=0 | src "a" | dst "b" | ns "n" | type STRING | payload "{}" */
    assert.equal(hex(out), '00000011' + '0800' + '120161' + '1a0162' + '22016e' + '2800' + '32027b7d');
});

test('encode/decode round trip with a payload longer than 127 bytes (multi-byte varint)', () => {
    const payload = {type: 'MEDIA_STATUS', title: 'Příliš žluťoučký kůň '.repeat(20)};
    const out = CastV2.encodeMessage({
        destination: CastV2.RECEIVER_ID,
        namespace: CastV2.NS_MEDIA,
        payload,
    });

    const msgs = new CastV2.FrameReader().push(out);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].source, CastV2.SENDER_ID);
    assert.equal(msgs[0].destination, CastV2.RECEIVER_ID);
    assert.equal(msgs[0].namespace, CastV2.NS_MEDIA);
    assert.equal(msgs[0].payloadType, CastV2.PAYLOAD_STRING);
    assert.deepEqual(JSON.parse(msgs[0].payloadUtf8), payload);
});

test('FrameReader: reassembles messages split at any byte and splits concatenated ones', () => {
    const a = CastV2.encodeMessage({namespace: CastV2.NS_HEARTBEAT, payload: {type: 'PING'}});
    const b = CastV2.encodeMessage({namespace: CastV2.NS_RECEIVER, payload: {type: 'GET_STATUS', requestId: 1}});
    const stream = new Uint8Array([...a, ...b]);

    for (let cut = 0; cut <= stream.length; cut++) {
        const reader = new CastV2.FrameReader();
        const msgs = [...reader.push(stream.subarray(0, cut)), ...reader.push(stream.subarray(cut))];
        assert.deepEqual(msgs.map(m => JSON.parse(m.payloadUtf8).type), ['PING', 'GET_STATUS'], `cut at ${cut}`);
    }
});

test('FrameReader: refuses a frame larger than the protocol allows', () => {
    const reader = new CastV2.FrameReader();
    assert.throws(() => reader.push(new Uint8Array([0x00, 0x10, 0x00, 0x01])), /too large/);
});

test('decodeMessage: binary payload and unknown fields are handled', () => {
    /* v=0 | ns "x" | type BINARY | binary 01 02 | unknown field 9 varint | unknown field 10 fixed32 */
    const body = new Uint8Array([0x08, 0x00, 0x22, 0x01, 0x78, 0x28, 0x01, 0x3a, 0x02, 0x01, 0x02, 0x48, 0x05, 0x55, 1, 2, 3, 4]);
    const msg = CastV2.decodeMessage(body);
    assert.equal(msg.namespace, 'x');
    assert.equal(msg.payloadType, CastV2.PAYLOAD_BINARY);
    assert.deepEqual([...msg.payloadBinary], [1, 2]);
    assert.equal(msg.payloadUtf8, null);
});

test('decodeMessage: a truncated field throws instead of reading garbage', () => {
    assert.throws(() => CastV2.decodeMessage(new Uint8Array([0x22, 0x05, 0x61])), /truncated/);
});

test('collectServices: dedupes interfaces, keeps a speaker group on the same IP, falls back without TXT id', () => {
    const devices = CastV2.collectServices([
        {ip: '10.0.0.5', port: 8009, hostname: 'a.local', txt: {id: 'aaa', fn: 'Living room', md: 'Chromecast'}},
        {ip: '10.0.0.5', port: 8009, hostname: 'a.local', txt: {id: 'aaa', fn: 'Living room', md: 'Chromecast'}},
        {ip: '10.0.0.5', port: 32187, hostname: 'g.local', txt: {id: 'ggg', fn: 'Whole house', md: 'Google Cast Group'}},
        {ip: '10.0.0.9', port: 8009, hostname: 'x.local', txt: {}},
    ]);

    assert.deepEqual(Object.keys(devices).sort(), ['aaa', 'cast-10.0.0.9-8009', 'ggg']);
    assert.deepEqual(devices['aaa'], {id: 'aaa', ip: '10.0.0.5', port: 8009, name: 'Living room', model: 'Chromecast'});
    assert.equal(devices['ggg'].port, 32187);
    assert.equal(devices['cast-10.0.0.9-8009'].name, 'x.local');
});

test('parseReceiverStatus: idle screen is no app, media namespace and fixed volume are detected', () => {
    let r = CastV2.parseReceiverStatus({
        volume: {level: 0.42, muted: false, controlType: 'attenuation'},
        applications: [{appId: 'E8C28D3C', displayName: 'Backdrop', isIdleScreen: true}],
    });
    assert.equal(r.app, null);
    assert.equal(r.volume, 0.42);
    assert.equal(r.fixedVolume, false);

    r = CastV2.parseReceiverStatus({
        volume: {level: 1, muted: true, controlType: 'fixed'},
        applications: [{
            appId: 'CC1AD845', displayName: 'Default Media Receiver', statusText: 'Ready',
            sessionId: 's1', transportId: 't1', namespaces: [{name: CastV2.NS_MEDIA}],
        }],
    });
    assert.deepEqual(r.app, {
        appId: 'CC1AD845', displayName: 'Default Media Receiver', statusText: 'Ready',
        sessionId: 's1', transportId: 't1', hasMedia: true,
    });
    assert.equal(r.muted, true);
    assert.equal(r.fixedVolume, true);

    /* an update without volume keeps the previous volume */
    const kept = CastV2.parseReceiverStatus({applications: []}, r);
    assert.equal(kept.volume, 1);
    assert.equal(kept.muted, true);
    assert.equal(kept.app, null);
});

test('parseMediaStatus: keeps metadata across updates of one session, finished media is null', () => {
    let m = CastV2.parseMediaStatus([{
        mediaSessionId: 7, playerState: 'PLAYING',
        media: {metadata: {title: 'Song', artist: 'Band'}},
    }]);
    assert.deepEqual(m, {mediaSessionId: 7, playerState: 'PLAYING', title: 'Song', artist: 'Band', supportedMediaCommands: null,
        duration: null, currentTime: null, playbackRate: 1, updated: 0});
    assert.equal(CastV2.isPlaying(m), true);

    m = CastV2.parseMediaStatus([{mediaSessionId: 7, playerState: 'PAUSED'}], m);
    assert.deepEqual(m, {mediaSessionId: 7, playerState: 'PAUSED', title: 'Song', artist: 'Band', supportedMediaCommands: null,
        duration: null, currentTime: null, playbackRate: 1, updated: 0});
    assert.equal(CastV2.isPlaying(m), false);

    /* other session: old metadata must not leak */
    const other = CastV2.parseMediaStatus([{mediaSessionId: 8, playerState: 'BUFFERING'}], m);
    assert.equal(other.title, '');
    assert.equal(CastV2.isPlaying(other), true);

    assert.equal(CastV2.parseMediaStatus([{mediaSessionId: 7, playerState: 'IDLE', idleReason: 'FINISHED'}], m), null);
    assert.equal(CastV2.parseMediaStatus([], m), null);
});

test('supportedMediaCommands: kept across updates of one session, decides previous/next', () => {
    let m = CastV2.parseMediaStatus([{mediaSessionId: 3, playerState: 'PLAYING', supportedMediaCommands: 1 | 64}]);
    assert.equal(CastV2.supports(m, CastV2.COMMAND_QUEUE_NEXT), true);
    assert.equal(CastV2.supports(m, CastV2.COMMAND_QUEUE_PREV), false);

    m = CastV2.parseMediaStatus([{mediaSessionId: 3, playerState: 'PAUSED'}], m);
    assert.equal(m.supportedMediaCommands, 1 | 64, 'kept from the previous status');

    const unknown = CastV2.parseMediaStatus([{mediaSessionId: 4, playerState: 'PLAYING'}], m);
    assert.equal(unknown.supportedMediaCommands, null, 'not leaked into another session');
    assert.equal(CastV2.supports(unknown, CastV2.COMMAND_QUEUE_PREV), true, 'unknown -> allowed');
    assert.equal(CastV2.supports(null, CastV2.COMMAND_QUEUE_NEXT), false, 'no media -> nothing to skip');
});

test('describe: what is shown under the device name', () => {
    const app = {displayName: 'Spotify', statusText: 'Casting: Spotify'};
    assert.equal(CastV2.describe(null, null), '');
    assert.equal(CastV2.describe(app, null), 'Casting: Spotify');
    assert.equal(CastV2.describe(app, {title: 'Song', artist: 'Band'}), 'Spotify: Song – Band');
    assert.equal(CastV2.describe({displayName: 'YouTube', statusText: ''}, {title: 'Video', artist: ''}), 'YouTube: Video');
});

/* --- mDNS ------------------------------------------------------------------------------------ */

const enc = (str) => [...new TextEncoder().encode(str)];
const labels = (name) => name.split('.').flatMap(l => [enc(l).length, ...enc(l)]).concat([0]);
const u16 = (n) => [(n >> 8) & 0xff, n & 0xff];
const rr = (name, type, rdata, ttl = 120) => [...name, ...u16(type), ...u16(0x8001), 0, 0, 0, ttl, ...u16(rdata.length), ...rdata];

/** response like a Chromecast sends it: PTR answer, SRV/TXT/A additional, names compressed */
function castResponse({withSrv = true, withA = true, ttl = 120} = {}) {
    const header = [0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, (withSrv ? 3 : 1) - (withA ? 0 : 1)];
    const out = [...header];
    const typeAt = out.length;                                /* "_googlecast._tcp.local" at offset 12 */
    const ptrRdata = [...[14, ...enc('Chromecast-abc')], 0xc0, typeAt];
    out.push(...rr(labels('_googlecast._tcp.local'), Mdns.TYPE_PTR, ptrRdata, ttl));
    const instanceAt = out.length - ptrRdata.length;          /* the instance name inside PTR rdata */
    if (withSrv) {
        out.push(...rr([0xc0, instanceAt], Mdns.TYPE_SRV, [0, 0, 0, 0, ...u16(8009), ...labels('abc.local')]));
        const txt = ['id=abc123', 'fn=Obývák', 'md=Chromecast'].flatMap(t => [enc(t).length, ...enc(t)]);
        out.push(...rr([0xc0, instanceAt], Mdns.TYPE_TXT, txt));
    }
    if (withA) {
        out.push(...rr(labels('abc.local'), Mdns.TYPE_A, [10, 0, 0, 5]));
    }
    return new Uint8Array(out);
}

test('mdns buildQuery: PTR question with the unicast-response bit', () => {
    const q = Mdns.buildQuery([['_googlecast._tcp.local', Mdns.TYPE_PTR]]);
    assert.equal(hex(q.subarray(0, 12)), '000000000001000000000000');
    assert.deepEqual([...q.subarray(12, q.length - 4)], labels('_googlecast._tcp.local'));
    assert.equal(hex(q.subarray(q.length - 4)), '000c8001');
});

test('mdns: a complete response with compressed names resolves to a cast device', () => {
    const records = Mdns.parseMessage(castResponse());
    assert.deepEqual(records.map(r => r.type), [Mdns.TYPE_PTR, Mdns.TYPE_SRV, Mdns.TYPE_TXT, Mdns.TYPE_A]);
    assert.equal(records[0].data, 'Chromecast-abc._googlecast._tcp.local');

    const collector = new Mdns.ServiceCollector('_googlecast._tcp.local');
    collector.addRecords(records);
    assert.deepEqual(collector.missingQuestions(), []);

    const devices = CastV2.collectServices(collector.services());
    assert.deepEqual(devices, {abc123: {id: 'abc123', ip: '10.0.0.5', port: 8009, name: 'Obývák', model: 'Chromecast'}});
});

test('mdns: missing SRV/TXT and then A are asked for, goodbye (ttl 0) is ignored', () => {
    const collector = new Mdns.ServiceCollector('_googlecast._tcp.local');
    collector.addRecords(Mdns.parseMessage(castResponse({withSrv: false, withA: false})));
    const inst = 'Chromecast-abc._googlecast._tcp.local';
    assert.deepEqual(collector.missingQuestions(), [[inst, Mdns.TYPE_SRV], [inst, Mdns.TYPE_TXT]]);
    assert.deepEqual(collector.services(), []);

    collector.addRecords(Mdns.parseMessage(castResponse({withA: false})));
    assert.deepEqual(collector.missingQuestions(), [['abc.local', Mdns.TYPE_A]]);

    collector.addRecords(Mdns.parseMessage(castResponse()));
    assert.equal(collector.services().length, 1);

    const other = new Mdns.ServiceCollector('_googlecast._tcp.local');
    other.addRecords(Mdns.parseMessage(castResponse({ttl: 0})));
    assert.deepEqual(other.services(), []);
});

test('mdns: malformed packets throw instead of looping or reading past the end', () => {
    /* one answer whose name is a pointer to itself */
    const loop = new Uint8Array([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0xc0, 12]);
    assert.throws(() => Mdns.parseMessage(loop), /pointer loop/);
    assert.throws(() => Mdns.parseMessage(castResponse().subarray(0, 40)), /truncated/);
    assert.throws(() => Mdns.parseMessage(new Uint8Array(5)), /truncated header/);
});

test('multizone: members of a speaker group as normalized cast UUIDs', () => {
    assert.equal(CastV2.normalizeId('B55E21C2-d5e5-a471-623e-a57f6e5fb024'), 'b55e21c2d5e5a471623ea57f6e5fb024');
    assert.deepEqual(CastV2.parseMultizoneStatus({devices: [
        {deviceId: 'b55e21c2-d5e5-a471-623e-a57f6e5fb024', name: 'Kitchen Speaker'},
        {deviceId: '21984d3c-c596-75d4-b970-5827f4c40c58', name: 'Study Room Soundbar'},
        {name: 'no id'},
    ]}), ['b55e21c2d5e5a471623ea57f6e5fb024', '21984d3cc59675d4b9705827f4c40c58']);
    assert.deepEqual(CastV2.parseMultizoneStatus(undefined), []);
});

test('mdns parseLocalAddresses: local IPv4 addresses from /proc/net/fib_trie, no loopback, no duplicates', () => {
    const fibTrie = [
        'Main:',
        '  +-- 0.0.0.0/0 3 0 5',
        '     |-- 0.0.0.0',
        '        /0 universe UNICAST',
        '     |-- 192.168.1.44',
        '        /32 host LOCAL',
        'Local:',
        '  +-- 0.0.0.0/0 3 0 5',
        '     |-- 10.8.0.2',
        '        /32 host LOCAL',
        '     |-- 127.0.0.1',
        '        /32 host LOCAL',
        '     |-- 192.168.1.0',
        '        /24 link UNICAST',
        '     |-- 192.168.1.44',
        '        /32 host LOCAL',
        '     |-- 192.168.1.255',
        '        /32 link BROADCAST',
    ].join('\n');
    assert.deepEqual(Mdns.parseLocalAddresses(fibTrie), ['192.168.1.44', '10.8.0.2']);
    assert.deepEqual(Mdns.parseLocalAddresses(''), []);
});

test('mdns addressToInt: the address bytes stay in network order in memory', () => {
    const value = Mdns.addressToInt('192.168.1.44');
    assert.deepEqual([...new Uint8Array(new Int32Array([value]).buffer)], [192, 168, 1, 44]);
});

test('summarize: what plays in a room of several devices', () => {
    const A = 'Spotify: A – X';
    const B = 'Spotify: B – Y';
    assert.equal(CastV2.summarize([]), '');
    assert.equal(CastV2.summarize([{label: '', playing: false}]), '');
    assert.equal(CastV2.summarize([{label: A, playing: true}, {label: A, playing: true}]), A, 'same song on a group and its members');
    assert.equal(CastV2.summarize([{label: 'YouTube', playing: false}, {label: A, playing: true}]), A, 'only playing devices count');
    assert.equal(CastV2.summarize([{label: 'YouTube', playing: false}, {label: 'Netflix', playing: false}]), 'YouTube (+1)', 'nothing plays: any label');
    assert.equal(CastV2.summarize([{label: B, playing: true}, {label: A, playing: true}, {label: A, playing: true}]), `${A} (+1)`, 'song on the most devices first');
});

test('summarize: a long title is shortened, the number of other songs stays visible', () => {
    const long = 'Spotify: A Very Long Song Title (Extended Club Remix 2026) – Some Artist feat. Another Artist';
    const one = CastV2.summarize([{label: long, playing: true}]);
    assert.equal(Array.from(one).length, 40);
    assert.ok(one.startsWith('Spotify: A Very Long Song Title') && one.endsWith('…'));

    const two = CastV2.summarize([{label: long, playing: true}, {label: long, playing: true}, {label: 'Spotify: B', playing: true}]);
    assert.equal(two, `${one} (+1)`);

    assert.equal(CastV2.truncate('short', 40), 'short');
    assert.equal(CastV2.truncate('😀😀😀😀😀', 3), '😀😀…', 'characters, not UTF-16 units');
});

test('media progress: position and length from MEDIA_STATUS, moving on while playing', () => {
    const status = [{mediaSessionId: 2, playerState: 'PLAYING', playbackRate: 1, currentTime: 100,
        supportedMediaCommands: 207, media: {streamType: 'BUFFERED', duration: 300, metadata: {title: 'T'}}}];
    const media = CastV2.parseMediaStatus(status, null, 1000);
    assert.equal(media.duration, 300);
    assert.equal(media.currentTime, 100);
    assert.equal(CastV2.seekable(media), true);
    assert.equal(CastV2.mediaPosition(media, 1010), 110, 'playing: the time passed is added');
    assert.equal(CastV2.mediaPosition(media, 2000), 300, 'not past the end');

    const paused = CastV2.parseMediaStatus([{...status[0], playerState: 'PAUSED'}], media, 1020);
    assert.equal(CastV2.mediaPosition(paused, 1100), 100, 'paused: stays');

    /* a status without currentTime of the same session: the estimated position */
    const partial = CastV2.parseMediaStatus([{mediaSessionId: 2, playerState: 'PLAYING'}], media, 1005);
    assert.equal(partial.currentTime, 105);
    assert.equal(partial.duration, 300, 'length kept from the session');

    const live = CastV2.parseMediaStatus([{mediaSessionId: 3, playerState: 'PLAYING', currentTime: 5,
        supportedMediaCommands: 207, media: {streamType: 'LIVE', metadata: {title: 'Radio'}}}], null, 0);
    assert.equal(CastV2.seekable(live), false, 'a live stream has no length');

    const noSeek = CastV2.parseMediaStatus([{...status[0], supportedMediaCommands: 1}], null, 0);
    assert.equal(CastV2.seekable(noSeek), false, 'the device does not allow seeking');
});
