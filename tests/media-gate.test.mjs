// Run: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { MediaGate, MEDIA_START_DELAY_MS, MEDIA_STOP_DELAY_MS } from '../extension/screen-sync/media-gate.js';

test('media gate: starts only after the media has played for a moment', () => {
    const g = new MediaGate();
    assert.equal(g.update(false, 0), false);
    assert.equal(g.update(true, 1000), false, 'a blip is not enough');
    assert.equal(g.update(true, 1000 + MEDIA_START_DELAY_MS - 1), false);
    assert.equal(g.update(true, 1000 + MEDIA_START_DELAY_MS), true);
});

test('media gate: a short blip of playing does not start, and resets the wait', () => {
    const g = new MediaGate();
    g.update(true, 0);
    g.update(false, 500);                       /* stopped again before the delay */
    assert.equal(g.update(true, 600), false);
    assert.equal(g.update(true, 600 + MEDIA_START_DELAY_MS - 1), false, 'the delay counts from the last start');
    assert.equal(g.update(true, 600 + MEDIA_START_DELAY_MS), true);
});

test('media gate: stops only after a longer pause (quiet scenes, track changes keep the sync)', () => {
    const g = new MediaGate();
    g.reset(true, 0);
    assert.equal(g.active, true);
    assert.equal(g.update(false, 10_000), true, 'paused: still active during the grace');
    assert.equal(g.update(false, 10_000 + MEDIA_STOP_DELAY_MS - 1), true);
    assert.equal(g.update(false, 10_000 + MEDIA_STOP_DELAY_MS), false);
    /* a track change: playing -> not playing for 2 s -> playing again keeps the sync */
    const h = new MediaGate();
    h.reset(true, 0);
    h.update(false, 1000); h.update(false, 3000);
    assert.equal(h.update(true, 3500), true);
    assert.equal(h.update(true, 60_000), true);
});

test('media gate: reset starts from a known state without delays', () => {
    const g = new MediaGate();
    g.reset(true, 5000);
    assert.equal(g.active, true);
    g.reset(false, 6000);
    assert.equal(g.active, false);
});

test('media gate: wait() says when the answer can change', () => {
    const g = new MediaGate();
    assert.equal(g.wait(0), -1, 'nothing pending');
    g.update(true, 100);
    assert.equal(g.wait(100), MEDIA_START_DELAY_MS);
    assert.equal(g.wait(100 + MEDIA_START_DELAY_MS + 5), 0);
    g.update(true, 100 + MEDIA_START_DELAY_MS);          /* active now */
    assert.equal(g.wait(5000), -1);
    g.update(false, 5000);
    assert.equal(g.wait(5000), MEDIA_STOP_DELAY_MS);
});
