// "Sync only while media plays" in the REAL philipshue-desktopsync/plugin.js, with a fake bridge,
// fake media watcher and fake clock (see tests/harness).
// Run: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';

/* stub gi:// and GNOME Shell imports before the plugin is loaded */
register('./harness/hooks.mjs', import.meta.url);

const {FakeClock} = await import('./harness/fake-clock.mjs');

globalThis.global = {display: {
    get_n_monitors: () => 1,
    get_monitor_geometry: () => ({width: 1920, height: 1080}),
    get_monitor_scale: () => 1,
}};
globalThis.__errors = [];

const {Plugin} = await import('../extension/plugins/philipshue-desktopsync/plugin.js');
const {bridges, AREA_ID, LIGHT_ID} = await import('./harness/stubs/bridge.mjs');
const {watchers} = await import('./harness/stubs/media-watcher.mjs');
const {instances} = await import('./harness/stubs/streamers.mjs');
const Main = await import('./harness/stubs/main.mjs');

const ID = 'bridge-id';

/** a plugin with "Sync only while media plays" on, connected to the fake bridge, area selected */
async function setup() {
    globalThis.__clock = new FakeClock();
    bridges.length = watchers.length = instances.length = Main.notifications.length = 0;
    const settings = {[ID]: {ip: '1.2.3.4', username: 'u', clientkey: 'k', name: 'Bridge', 'media-only': 'true'}};
    const plugin = new Plugin(ID, 'philipshue-desktopsync', {}, '/x', settings, null);
    plugin.miscStorage['streamingID'] = AREA_ID;
    plugin.settingRead(false);
    plugin.preparePlugin();
    const bridge = bridges[0];
    plugin.requestData();
    await globalThis.__clock.advance(100);
    return {plugin, bridge, clock: globalThis.__clock};
}

const live = () => instances.filter((s) => !s.destroyed);

test('media sync: starts with media, stops when it stops, and STARTS AGAIN with the next media', async () => {
    const {plugin, bridge, clock} = await setup();

    plugin.switchSingle('sync-screen', true);                  /* user switches "start with media" on */
    await clock.advance(100);
    assert.equal(live().length, 0, 'nothing streams before media plays');
    const w = watchers[0];

    /* 1st media */
    w.setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 1, '1st start: streamer created');
    assert.equal(live()[0].connected, true, '1st start: DTLS connect requested');
    assert.equal(bridge.areaStatus, 'active');

    /* media stops */
    w.setPlaying(false);
    await clock.advance(10_000);
    assert.equal(live().length, 0, 'stopped with the media');
    assert.equal(bridge.areaStatus, 'inactive');

    /* 2nd media: must start by itself */
    w.setPlaying(true);
    await clock.advance(5000);
    assert.equal(live().length, 1, '2nd start: streamer created again');
    assert.equal(live()[0].connected, true, '2nd start: DTLS connect requested');
    assert.equal(bridge.areaStatus, 'active');
    assert.deepEqual(globalThis.__errors, []);
});

test('media sync: starts again also when the menu refreshed the bridge data while streaming', async () => {
    const {plugin, bridge, clock} = await setup();

    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    const w = watchers[0];

    w.setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 1);

    /* the panel menu refreshes the data (opening the menu does this): the area is 'active' now */
    plugin.requestData();
    await clock.advance(200);

    w.setPlaying(false);
    await clock.advance(10_000);
    assert.equal(live().length, 0);
    assert.equal(bridge.areaStatus, 'inactive');

    w.setPlaying(true);
    await clock.advance(5000);
    assert.equal(live().length, 1, 'stale "area is active" must not block the next start');
    assert.equal(bridge.areaStatus, 'active');
});

/** the lights the bridge was told to restore (after the stream ended) */
const restored = (bridge) => bridge.calls.filter((c) => c[0] === 'setLight');

test('media sync: lights go back to their earlier state when the media stops', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    const w = watchers[0];

    w.setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 1);
    assert.equal(restored(bridge).length, 0, 'nothing is restored while streaming');

    w.setPlaying(false);
    await clock.advance(12_000);
    const calls = restored(bridge);
    assert.equal(calls.length, 1, 'the light was restored once');
    assert.equal(calls[0][1], 'light-1');
    assert.deepEqual(calls[0][2].dimming, {brightness: 80}, 'with the brightness it had before');
    assert.deepEqual(calls[0][2].color, {xy: {x: 0.3, y: 0.3}}, 'and its colour');
});

test('media sync: switching the sync off by hand while it streams restores the lights', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    const w = watchers[0];

    w.setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 1);

    plugin.switchSingle('sync-screen', false);          /* the user switches "Screen" off */
    await clock.advance(5000);
    assert.equal(live().length, 0, 'stream is stopped');
    assert.equal(bridge.areaStatus, 'inactive');
    const calls = restored(bridge);
    assert.equal(calls.length, 1, 'lights are put back');
    assert.deepEqual(calls[0][2].dimming, {brightness: 80});

    /* and it no longer follows the media */
    w.setPlaying(false);
    w.setPlaying(true);
    await clock.advance(5000);
    assert.equal(live().length, 0, 'switched off: media does not start it again');
});

test('media sync: switching off while only waiting for media changes nothing on the lights', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    plugin.switchSingle('sync-screen', false);
    await clock.advance(5000);
    assert.equal(restored(bridge).length, 0, 'the lights were never touched');
});

/* light-2 as a second light of the area */
function addSecondLight(plugin, bridge) {
    bridge.lights.push({id: 'light-2', on: {on: true}, dimming: {brightness: 30}, color: {xy: {x: 0.5, y: 0.4}}});
    plugin._entertainmentData[0]['light_services'].push({rid: 'light-2', rtype: 'light'});
}

test('media sync: shutdown while streaming stops the stream, then restores the lights (not blocking)', async () => {
    const {plugin, bridge, clock} = await setup();
    addSecondLight(plugin, bridge);
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    watchers[0].setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 1);

    plugin.onShutdown();

    assert.equal(restored(bridge).length, 0, 'nothing is sent before the stream is stopped');
    await clock.advance(50);                            /* the bridge answers the stop */
    assert.equal(bridge.areaStatus, 'inactive');
    assert.equal(restored(bridge).length, 1, 'one light after another');
    await clock.advance(50);                            /* the bridge answers the first light */
    const calls = restored(bridge);
    assert.equal(calls.length, 2, 'both lights are put back');
    assert.ok(calls.every((c) => c[3]), 'with detached requests');
    assert.deepEqual(calls.find((c) => c[1] === LIGHT_ID)[2].dimming, {brightness: 80});
    assert.deepEqual(bridge.ignoredLights, [], 'only after the stream was stopped');

    plugin.onShutdown();
    await clock.advance(1000);
    assert.equal(restored(bridge).length, 2, 'a second call restores nothing twice');
});

test('media sync: shutdown with an unreachable bridge sends no light requests', async () => {
    const {plugin, bridge, clock} = await setup();
    addSecondLight(plugin, bridge);
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    watchers[0].setPlaying(true);
    await clock.advance(3000);

    bridge.reachable = false;
    plugin.onShutdown();
    await clock.advance(1000);

    assert.ok(bridge.calls.some((c) => c[0] === 'disableStreamDetached'));
    assert.equal(restored(bridge).length, 0, 'stopping the stream failed: no light request follows');
});

test('media sync: shutdown stops restoring at the first light the bridge does not answer', async () => {
    const {plugin, bridge, clock} = await setup();
    addSecondLight(plugin, bridge);
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    watchers[0].setPlaying(true);
    await clock.advance(3000);

    plugin.onShutdown();
    await clock.advance(50);                            /* the stream is stopped */
    bridge.reachable = false;
    await clock.advance(1000);

    assert.equal(restored(bridge).length, 1, 'one failed request, the other light is not tried');
});

test('media sync: shutdown while a restore is half done finishes it', async () => {
    const {plugin, bridge, clock} = await setup();
    addSecondLight(plugin, bridge);
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    const w = watchers[0];
    w.setPlaying(true);
    await clock.advance(3000);

    w.setPlaying(false);
    await clock.advance(8000 + 50 + 50 + 3000 + 50);     /* stop delay, bridge answer, first light restored */
    assert.equal(restored(bridge).length, 1, 'restore is under way: one of two lights');

    plugin.onShutdown();
    await clock.advance(50);
    assert.equal(restored(bridge).length, 2, 'the other light is restored');
    assert.equal(restored(bridge)[1][3], true);
    await clock.advance(5000);
    assert.equal(restored(bridge).length, 2, 'and no timer restores it again');
});

test('media sync: extension disabled while streaming stops the stream without blocking light restore', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    watchers[0].setPlaying(true);
    await clock.advance(3000);

    plugin.destroy();

    assert.ok(bridge.calls.some((c) => c[0] === 'disableStreamDetached'), 'the stream is stopped');
    assert.equal(restored(bridge).length, 0, 'no restore on disable (e.g. screen lock)');

    await clock.advance(5000);
    assert.equal(bridge.areaStatus, 'inactive');
    assert.equal(restored(bridge).length, 0, 'no restore left behind on a timer');
});

test('media sync: a duplicate or late stream-disabled event changes nothing', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    const w = watchers[0];

    /* while waiting for media: no stream, so the event is not about us and must not end the waiting */
    bridge.emit('stream-disabled');
    w.setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 1, 'still follows the media');

    w.setPlaying(false);
    await clock.advance(12_000);
    assert.equal(live().length, 0);
    assert.equal(restored(bridge).length, 1);

    /* the same answer arrives twice */
    bridge.emit('stream-disabled');
    assert.equal(restored(bridge).length, 1, 'the lights are not restored twice');
    w.setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 1, 'the next media starts it again');
    assert.deepEqual(globalThis.__errors, []);
});

test('stream: a failed DTLS handshake starts the stream once more', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    watchers[0].setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 1);
    const first = live()[0];

    first.failHandshake();
    await clock.advance(3000);

    assert.equal(first.destroyed, true, 'the dead stream is dropped');
    assert.equal(live().length, 1, 'a new stream is up');
    assert.notEqual(live()[0], first);
    assert.equal(bridge.calls.filter((c) => c[0] === 'enableStream').length, 2);
    assert.equal(bridge.areaStatus, 'active');
    assert.deepEqual(restored(bridge), [], 'the lights are not touched while it retries');
});

test('stream: gives up after the retry fails too, stays armed, and the next media tries again', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    const w = watchers[0];
    w.setPlaying(true);
    await clock.advance(3000);

    live()[0].failHandshake();
    await clock.advance(3000);
    live()[0].failHandshake();                          /* the retry fails as well */
    await clock.advance(4000);

    assert.equal(live().length, 0, 'no half-open stream is left');
    assert.equal(bridge.areaStatus, 'inactive');
    assert.equal(restored(bridge).length, 1, 'the lights are put back');
    assert.ok(Main.notifications.some((n) => /did not accept/.test(n.text)), 'the user is told');
    assert.equal(bridge.calls.filter((c) => c[0] === 'enableStream').length, 2, 'only one retry');
    globalThis.__errors.length = 0;                     /* the give-up is logged as an error on purpose */

    /* media goes away and comes back: a fresh attempt with a fresh retry budget */
    w.setPlaying(false);
    await clock.advance(10_000);
    w.setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 1, 'the next media starts it again');
    assert.equal(bridge.areaStatus, 'active');
});

test('stream: a failed handshake without media mode ends the stream instead of leaving it dead', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin._pluginSettings[ID]['media-only'] = 'false';
    plugin.settingRead(false);
    plugin.switchSingle('sync-screen', true);
    await clock.advance(1000);
    assert.equal(live().length, 1);

    live()[0].failHandshake();
    await clock.advance(3000);
    live()[0].failHandshake();
    await clock.advance(3000);

    assert.equal(live().length, 0);
    assert.equal(bridge.areaStatus, 'inactive');
    globalThis.__errors.length = 0;
});

/** the bridge goes away and comes back (Wi-Fi, bridge reboot): what the plugin sees */
async function connectionLostAndBack(plugin, bridge, clock, {backAfterMs = 5000} = {}) {
    bridge.areaStatus = 'inactive';             /* the bridge ended the session by itself */
    bridge.emit('connection-problem');
    await clock.advance(backAfterMs);
    plugin.requestData();                       /* the reconnect logic asks again */
    await clock.advance(3000);
}

test('connection lost while waiting for media: follows the media again after reconnecting', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);

    await connectionLostAndBack(plugin, bridge, clock);
    assert.equal(watchers.length, 2, 'a new watcher is looking for media');

    watchers[1].setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 1, 'the media starts the sync');
    assert.equal(Main.notifications.filter((n) => /Waiting for sound/.test(n.text)).length, 1,
        'the "waiting" message is shown once, not again after the reconnect');
});

test('connection lost while streaming: media still playing, streams again with the ORIGINAL lights remembered', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    watchers[0].setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 1);
    bridge.lights[0].dimming.brightness = 5;    /* what the lamp shows while the stream ran */

    await connectionLostAndBack(plugin, bridge, clock);
    await clock.advance(3000);
    assert.equal(live().length, 1, 'streaming again');
    assert.equal(bridge.areaStatus, 'active');

    watchers.at(-1).setPlaying(false);
    await clock.advance(12_000);
    const calls = restored(bridge);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0][2].dimming, {brightness: 80}, 'back to the state before the first stream');
});

test('connection lost while streaming, media stopped meanwhile: lights go back after reconnecting', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    watchers[0].setPlaying(true);
    await clock.advance(3000);
    watchers[0].playing = false;                /* nobody is watching any more */

    await connectionLostAndBack(plugin, bridge, clock);
    await clock.advance(4000);

    assert.equal(live().length, 0);
    assert.equal(restored(bridge).length, 1, 'the lamps are put back');
    assert.deepEqual(bridge.ignoredLights, []);
});

test('connection lost: switching off meanwhile means no re-arm', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);

    bridge.emit('connection-problem');
    plugin.switchSingle('sync-screen', false);  /* the user decides while the bridge is away */
    await clock.advance(5000);
    plugin.requestData();
    await clock.advance(3000);

    assert.equal(watchers.length, 1, 'no new watcher');
    watchers[0].setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 0);
});

test('connection lost: media option switched off meanwhile means no re-arm', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);

    bridge.emit('connection-problem');
    plugin._pluginSettings[ID]['media-only'] = 'false';
    plugin.settingRead(false);
    await clock.advance(5000);
    plugin.requestData();
    await clock.advance(3000);

    assert.equal(watchers.length, 1, 'no new watcher');
    assert.equal(live().length, 0, 'the sync does not start by itself without media mode');
});

test('connection lost: opening the menu (data refresh) does not arm twice', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    await connectionLostAndBack(plugin, bridge, clock);
    plugin.requestData();
    plugin.requestData();
    await clock.advance(3000);
    assert.equal(watchers.length, 2, 'armed once after the reconnect');
});

test('blocked start: stale "area is busy" data is refreshed and the sync starts', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);

    /* another application streamed when the menu was opened, and has ended since */
    bridge.areaStatus = 'active';
    plugin.requestData();
    await clock.advance(200);
    bridge.areaStatus = 'inactive';
    const asked = bridge.calls.filter((c) => c[0] === 'getEntertainment').length;

    watchers[0].setPlaying(true);
    await clock.advance(3000);

    assert.equal(bridge.calls.filter((c) => c[0] === 'getEntertainment').length, asked + 1, 'asked the bridge once');
    assert.equal(live().length, 1, 'and started with the fresh answer');
});

test('blocked start: another application really streams, the sync starts when it ends', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);

    bridge.areaStatus = 'active';                       /* another application */
    plugin.requestData();
    await clock.advance(200);

    watchers[0].setPlaying(true);
    await clock.advance(3000);
    assert.equal(live().length, 0, 'blocked while the other application streams');
    const asked = () => bridge.calls.filter((c) => c[0] === 'getEntertainment').length;
    const askedBlocked = asked();

    await clock.advance(60_000);                        /* it keeps asking, but not in a tight loop */
    assert.ok(asked() - askedBlocked >= 1 && asked() - askedBlocked <= 3, `asked ${asked() - askedBlocked} more times`);
    assert.equal(live().length, 0);

    bridge.areaStatus = 'inactive';                     /* the other application ends */
    await clock.advance(35_000);
    assert.equal(live().length, 1, 'now it starts');
    assert.equal(bridge.areaStatus, 'active');
});

test('blocked start: stops asking when the sync is switched off', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    bridge.areaStatus = 'active';
    plugin.requestData();
    await clock.advance(200);
    watchers[0].setPlaying(true);
    await clock.advance(3000);
    const asked = () => bridge.calls.filter((c) => c[0] === 'getEntertainment').length;

    plugin.switchSingle('sync-screen', false);          /* the user gives up */
    bridge.areaStatus = 'inactive';
    const before = asked();
    await clock.advance(120_000);
    assert.equal(asked(), before, 'no more requests');
    assert.equal(live().length, 0, 'and nothing starts');
});

test('media sync: three rounds in a row', async () => {
    const {plugin, bridge, clock} = await setup();
    plugin.switchSingle('sync-screen', true);
    await clock.advance(100);
    const w = watchers[0];
    for (let round = 1; round <= 3; round++) {
        w.setPlaying(true);
        await clock.advance(3000);
        assert.equal(live().length, 1, `round ${round}: started`);
        w.setPlaying(false);
        await clock.advance(10_000);
        assert.equal(live().length, 0, `round ${round}: stopped`);
    }
    assert.equal(bridge.areaStatus, 'inactive');
});
