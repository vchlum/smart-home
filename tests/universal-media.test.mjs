// The REAL smart-home-universal/plugin.js forwarding volume and media buttons to merged plugins.
// Run: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';

register('./harness/hooks.mjs', import.meta.url);

const {Plugin} = await import('../extension/plugins/smart-home-universal/plugin.js');

/** merged plugin recording the calls it gets: a cast-like media plugin or a light plugin */
function fakePlugin(withMedia) {
    const calls = [];
    const record = (name) => (...args) => calls.push([name, ...args]);
    const p = {calls};
    if (! withMedia) {
        p.brightnessGroup = record('brightnessGroup');
        p.brightnessSingle = record('brightnessSingle');
    } else {
        for (const name of ['seekSingle', 'volumeSingle', 'volumeGroup', 'playPauseSingle', 'playPauseGroup',
            'nextSingle', 'nextGroup', 'previousSingle', 'previousGroup']) {
            p[name] = record(name);
        }
    }
    return p;
}

function setup() {
    const universal = new Plugin('smart-home-universal', 'smart-home-universal', {}, '/x', {}, null);
    const cast = fakePlugin(true);
    const lights = fakePlugin(false);
    universal._plugins = {'google-cast': cast, 'philipshue-bridge::B1': lights};
    /* the room "Living room" consists of two cast groups and one light group */
    universal.data = {groups: {'Living room': {groupsIds: [
        'google-cast::Living room',
        'google-cast::Upstairs',
        'philipshue-bridge::B1::room1',
    ]}}};
    return {universal, cast, lights};
}

test('single device: volume and media buttons reach the merged plugin with its own device id', () => {
    const {universal, cast} = setup();
    universal.volumeSingle('google-cast::tv', 0.4);
    universal.playPauseSingle('google-cast::tv');
    universal.nextSingle('google-cast::tv');
    universal.previousSingle('google-cast::tv');
    assert.deepEqual(cast.calls, [
        ['volumeSingle', 'tv', 0.4],
        ['playPauseSingle', 'tv'],
        ['nextSingle', 'tv'],
        ['previousSingle', 'tv'],
    ]);
});

test('room: one call per plugin, so a room of two cast groups skips one track, not two', () => {
    const {universal, cast, lights} = setup();
    const ids = ['google-cast::tv', 'google-cast::grp', 'philipshue-bridge::B1::lamp'];

    universal.nextGroup('Living room', ids);
    universal.playPauseGroup('Living room', ids);
    universal.volumeGroup('Living room', ids, 0.2);

    assert.deepEqual(cast.calls, [
        ['nextGroup', 'Living room', ['tv', 'grp']],
        ['playPauseGroup', 'Living room', ['tv', 'grp']],
        ['volumeGroup', 'Living room', ['tv', 'grp'], 0.2],
    ]);
    assert.deepEqual(lights.calls, [], 'lights have no media and no volume');
});

test('room brightness does not reach the cast plugin (it has no brightness)', () => {
    const {universal, cast, lights} = setup();
    universal.brightnessGroup('Living room', ['google-cast::tv', 'philipshue-bridge::B1::lamp'], 0.8);
    assert.deepEqual(cast.calls, []);
    assert.equal(lights.calls.length, 1);
    assert.deepEqual(lights.calls[0], ['brightnessGroup', 'room1', ['lamp'], 0.8]);
});

/** merged plugin with data, as the universal menu parses it */
function dataPlugin(groups) {
    return {data: {config: {}, devices: {}, groups}};
}

function parse(order) {
    const universal = new Plugin('smart-home-universal', 'smart-home-universal', {}, '/x', {}, null);
    universal.preparePlugin();
    universal.rebuildMenuDo = () => {};
    universal._plugins = {
        'google-cast': dataPlugin({
            'Kitchen': {name: 'Kitchen', icon: 'volume.svg', 'icon-exclusive': true},
            'Study': {name: 'Study', icon: 'volume.svg', 'icon-exclusive': true},
        }),
        'shelly': dataPlugin({'Kitchen': {name: 'Kitchen'}}),
        'philipshue-bridge::B1': dataPlugin({'r1': {name: 'Study', icon: 'HueIcons/roomsStudy.svg'}}),
    };
    for (const pluginID of order) {
        universal._parseData(pluginID);
    }
    return universal.data['groups'];
}

test('room icon: speaker only for a room of cast devices alone, in any order of parsing', () => {
    for (const order of [['google-cast', 'shelly', 'philipshue-bridge::B1'], ['philipshue-bridge::B1', 'shelly', 'google-cast']]) {
        const groups = parse(order);
        assert.equal(groups['Kitchen']['icon'], undefined, `cast + shelly room without icon -> default bulb (${order})`);
        assert.equal(groups['Study']['icon'], 'HueIcons/roomsStudy.svg', `cast + hue room keeps the hue icon (${order})`);
    }
});

test('room icon: a cast-only room gets the speaker', () => {
    const groups = parse(['google-cast']);
    assert.equal(groups['Kitchen']['icon'], 'volume.svg');
    assert.equal(groups['Study']['icon'], 'volume.svg');
});

test('room subtitle: what plays, merged from the plugins in the room', () => {
    const universal = new Plugin('smart-home-universal', 'smart-home-universal', {}, '/x', {}, null);
    universal.preparePlugin();
    universal.rebuildMenuDo = () => {};
    universal._plugins = {
        'google-cast': {data: {config: {'_all_': {subname: 'Spotify: A'}}, devices: {},
            groups: {'Kitchen': {name: 'Kitchen', subname: 'Spotify: A'}}}},
        'shelly': dataPlugin({'Kitchen': {name: 'Kitchen'}}),
    };
    universal._parseData('google-cast');
    universal._parseData('shelly');
    assert.equal(universal.data['groups']['Kitchen']['subname'], 'Spotify: A');
    assert.equal(universal.data['config']['_all_']['subname'], 'Spotify: A');

    universal._plugins['google-cast'].data.groups['Kitchen'].subname = '';
    universal._plugins['google-cast'].data.config['_all_'].subname = '';
    universal._parseData('google-cast');
    assert.equal(universal.data['groups']['Kitchen']['subname'], '', 'stopped playing');
    assert.equal(universal.data['config']['_all_']['subname'], '');
});

test('progress of a single device reaches the merged plugin with its own device id', () => {
    const {universal, cast} = setup();
    universal.seekSingle('google-cast::abc', 0.5);
    assert.deepEqual(cast.calls, [['seekSingle', 'abc', 0.5]]);
});
