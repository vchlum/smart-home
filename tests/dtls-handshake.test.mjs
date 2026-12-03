// DTLS handshake retries of dtlsclient.js (the real class, GIO replaced by stubs, fake clock).
// Run: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';

register('./harness/hooks.mjs', import.meta.url);

const {FakeClock} = await import('./harness/fake-clock.mjs');
const {DTLSClient} = await import('../extension/plugins/philipshue-desktopsync/dtlsclient.js');

/** a client whose network side is a log: what is sent, cancelled and reset, and when */
function setup() {
    globalThis.__clock = new FakeClock();
    globalThis.__errors = [];
    const log = [];
    const client = new DTLSClient();
    client._ouputCancelleable = {
        reset: () => log.push(['reset', globalThis.__clock.now()]),
        cancel: () => log.push(['cancel', globalThis.__clock.now()]),
    };
    client._sendHandshakeRequest = () => log.push(['send', globalThis.__clock.now()]);
    const events = [];
    client.connect('failed', () => events.push('failed'));
    return {client, log, events, clock: globalThis.__clock};
}

const times = (log, what) => log.filter((e) => e[0] === what).map((e) => e[1]);

test('handshake: retried twice, then reported as failed (once)', async () => {
    const {client, log, events, clock} = setup();
    client._initiateHandshake(0);
    await clock.advance(5000);

    assert.equal(times(log, 'send').length, 3, 'three attempts');
    assert.deepEqual(events, ['failed']);
    assert.equal(globalThis.__errors.length, 1, 'logged');
    assert.equal(times(log, 'reset').length, 3, 'a reset only before a send');
});

test('handshake: a new write never starts right after the cancel (the pending-operation error)', async () => {
    const {client, log, clock} = setup();
    client._initiateHandshake(0);
    await clock.advance(5000);

    const cancels = times(log, 'cancel');
    const sends = times(log, 'send');
    assert.equal(cancels.length, 3, 'every unanswered attempt is cancelled, the last one before giving up');
    for (let i = 0; i < sends.length - 1; i++) {
        assert.ok(sends[i + 1] - cancels[i] >= 50, `retry ${i + 1} waits for the cancelled write to finish`);
    }
});

test('handshake: no retry once it finished', async () => {
    const {client, log, events, clock} = setup();
    client._initiateHandshake(0);
    await clock.advance(100);
    client._handshakeInProgress = false;                /* the bridge answered */
    await clock.advance(5000);

    assert.equal(times(log, 'send').length, 1);
    assert.deepEqual(events, []);
});

test('handshake: closing the connection stops the retries', async () => {
    const {client, log, events, clock} = setup();
    client._initiateHandshake(0);
    await clock.advance(220);                           /* first retry is waiting for the cancel */
    client.clearTimers();
    await clock.advance(5000);

    assert.equal(times(log, 'send').length, 1);
    assert.deepEqual(events, []);
});

test('handshake write: a cancelled or pending write is not an error', () => {
    const {client} = setup();
    const outcomes = [];
    client._loghex = () => {};
    client._outputStream = {
        write_all_async: (msg, prio, cancel, cb) => cb(null, 'res'),
        write_all_finish: () => { throw err; },
    };
    let err;
    for (const code of ['cancelled', 'pending']) {
        err = {matches: (domain, c) => c === code, toString: () => code};
        client._sendMsg([1], () => outcomes.push('callback'));     /* must not throw */
    }
    assert.deepEqual(outcomes, [], 'no follow-up after a failed write');
});
