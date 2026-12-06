// The REAL google-cast/plugin.js with fake cast devices (tests/harness/stubs/google-cast-api.mjs):
// menu data from device status, when the menu must be rebuilt, and which commands are sent.
// Run: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';

register('./harness/hooks.mjs', import.meta.url);

const {Plugin, iconForModel} = await import('../extension/plugins/google-cast/plugin.js');
const {devices, discoveries} = await import('./harness/stubs/google-cast-api.mjs');

const MEDIA_APP = {displayName: 'Spotify', statusText: 'Casting', sessionId: 's', transportId: 't', hasMedia: true};

/** plugin with a TV and a speaker group on the same IP address, the menu counts its rebuilds */
function setup() {
    devices.length = 0;
    const settings = {
        '_general_': {'hide-unavailable': 'false'},
        'tv': {ip: '10.0.0.5', port: '8009', name: 'TV', group: 'Living room', model: 'Chromecast', access: 'true'},
        'grp': {ip: '10.0.0.5', port: '32187', name: 'House', group: 'Living room', model: 'Google Cast Group', access: 'true'},
    };
    const plugin = new Plugin('google-cast', 'google-cast', {}, '/x', settings, null);
    plugin.rebuilds = 0;
    plugin.dataReady = function () {
        if (this._needsRebuild) {
            this.rebuilds++;
            this._needsRebuild = false;
        }
    };
    plugin.preparePlugin();
    const [tv, grp] = devices;
    return {plugin, tv, grp, settings};
}

test('a device per configured cast, connected on start, a group on its own port', () => {
    const {tv, grp} = setup();
    assert.equal(devices.length, 2);
    assert.deepEqual([tv.ip, tv.port, grp.ip, grp.port], ['10.0.0.5', 8009, '10.0.0.5', 32187]);
    assert.deepEqual(tv.commands, ['connect']);
});

test('the device shows up in the menu with its first status, volume slider (not brightness), nothing playing = no media buttons', () => {
    const {plugin, tv} = setup();
    assert.deepEqual(plugin.data['devices'], {}, 'nothing before the device answers');

    tv.report({volume: 0.25});
    const d = plugin.data['devices']['tv'];
    assert.equal(plugin.rebuilds, 1, 'new device -> rebuild');
    assert.deepEqual(d['capabilities'], ['subtext', 'volume']);
    assert.equal(d['volume'], 0.25);
    assert.equal(d['subname'], '');
    assert.deepEqual(d['groups'], ['Living room']);
    assert.equal(d['icon'], 'HueIcons/otherWatchingMovie.svg');
    assert.equal(plugin.data['groups']['Living room']['name'], 'Living room');
});

test('media appears -> rebuild with media buttons; play/pause only refreshes', () => {
    const {plugin, tv} = setup();
    tv.report({volume: 0.5});

    tv.report({app: MEDIA_APP}, {mediaSessionId: 1, playerState: 'PLAYING', title: 'Song', artist: 'Band', supportedMediaCommands: null});
    let d = plugin.data['devices']['tv'];
    assert.equal(plugin.rebuilds, 2, 'media buttons appeared -> rebuild');
    assert.deepEqual(d['capabilities'], ['subtext', 'volume', 'media']);
    assert.equal(d['playing'], true);
    assert.equal(d['media_previous'], true, 'unknown support -> buttons shown');
    assert.equal(d['media_next'], true);
    assert.equal(d['subname'], 'Spotify: Song – Band');

    tv.report({app: MEDIA_APP}, {mediaSessionId: 1, playerState: 'PAUSED', title: 'Song', artist: 'Band', supportedMediaCommands: null});
    d = plugin.data['devices']['tv'];
    assert.equal(plugin.rebuilds, 2, 'same controls -> no rebuild');
    assert.equal(d['playing'], false);
});

test('previous/next follow the commands the cast app supports', () => {
    const {plugin, tv} = setup();
    /* PAUSE | SEEK | QUEUE_NEXT, no QUEUE_PREV */
    tv.report({app: MEDIA_APP}, {mediaSessionId: 1, playerState: 'PLAYING', title: 'T', artist: '', supportedMediaCommands: 1 | 2 | 64});
    const d = plugin.data['devices']['tv'];
    assert.equal(d['media_next'], true);
    assert.equal(d['media_previous'], false);
});

test('media buttons and slider send commands, group play/pause pauses all if anything plays', () => {
    const {plugin, tv, grp} = setup();
    tv.report({volume: 0.5, muted: true, app: MEDIA_APP}, {mediaSessionId: 1, playerState: 'PLAYING', title: 'T', artist: ''});
    grp.report({volume: 0.1, app: MEDIA_APP}, {mediaSessionId: 2, playerState: 'PAUSED', title: 'T', artist: ''});

    plugin.playPauseSingle('tv');
    plugin.nextSingle('tv');
    plugin.previousSingle('tv');
    plugin.volumeSingle('tv', 0.3);
    plugin.volumeGroup('Living room', ['tv', 'grp'], 0.6);
    plugin.playPauseGroup('Living room', ['tv', 'grp']);
    plugin.nextGroup('Living room', ['tv', 'grp']);

    assert.deepEqual(tv.commands, ['connect', 'play-pause', 'next', 'previous', 'muted:false', 'volume:0.3', 'muted:false', 'volume:0.6', 'pause', 'next']);
    assert.deepEqual(grp.commands, ['connect', 'volume:0.6', 'pause', 'next']);
    assert.equal(plugin.data['devices']['tv']['volume'], 0, 'muted device shows zero volume');

    /* nothing plays -> group play/pause plays all */
    tv.media.playerState = 'PAUSED';
    plugin.playPauseGroup('Living room', ['tv', 'grp']);
    assert.equal(tv.commands.at(-1), 'play');
    assert.equal(grp.commands.at(-1), 'play');
});

test('fixed volume (e.g. a TV controlled by its remote) has no slider', () => {
    const {plugin, tv} = setup();
    tv.report({volume: 1, fixedVolume: true});
    assert.deepEqual(plugin.data['devices']['tv']['capabilities'], ['subtext']);
});

test('a dropped device leaves the menu; the last one dropped means connection closed', () => {
    const {plugin, tv, grp} = setup();
    let closed = 0;
    plugin.connectionClosed = () => closed++;
    tv.report({volume: 0.5});
    grp.report({volume: 0.5});
    const rebuilds = plugin.rebuilds;

    tv.drop();
    assert.equal(plugin.data['devices']['tv'], undefined);
    assert.ok(plugin.data['devices']['grp']);
    assert.equal(plugin.rebuilds, rebuilds + 1);
    assert.equal(closed, 0);

    grp.drop();
    assert.equal(closed, 1);
});

test('menu open asks connected devices for status and reconnects the others', () => {
    const {plugin, tv, grp} = setup();
    tv.report({volume: 0.5});
    plugin.requestData();
    assert.deepEqual(tv.commands, ['connect', 'status']);
    assert.deepEqual(grp.commands, ['connect', 'connect']);
});

test('settings: rename keeps the connection, changed address reconnects, removed device is closed', () => {
    const {plugin, tv, grp, settings} = setup();
    tv.report({volume: 0.5});

    settings['tv']['name'] = 'Bedroom TV';
    plugin.settingRead(true);
    assert.equal(devices.length, 2, 'no new connection');
    assert.equal(plugin.data['devices']['tv']['name'], 'Bedroom TV');

    settings['grp']['port'] = '32188';
    plugin.settingRead(true);
    assert.equal(grp.cleared, true);
    assert.equal(devices.length, 3);
    assert.equal(devices[2].port, 32188);

    delete settings['tv'];
    plugin.settingRead(true);
    assert.equal(tv.cleared, true);
    assert.equal(plugin.data['devices']['tv'], undefined);
});

test('destroy closes every connection', () => {
    const {plugin, tv, grp} = setup();
    plugin.destroy();
    assert.equal(tv.cleared, true);
    assert.equal(grp.cleared, true);
});

test('no brightness on a cast device, so a universal brightness slider cannot touch its volume', () => {
    const {plugin, tv} = setup();
    tv.report({volume: 0.5});
    assert.equal(plugin.data['devices']['tv']['capabilities'].includes('brightness'), false);
    assert.equal(plugin.data['devices']['tv']['brightness'], undefined);
    assert.equal(plugin.brightnessSingle, undefined);
    assert.equal(plugin.brightnessGroup, undefined);
});

test('rooms and "All rooms" use the volume icon', () => {
    const {plugin, tv} = setup();
    tv.report({volume: 0.5});
    assert.equal(plugin.data['groups']['Living room']['icon'], 'volume.svg');
    assert.equal(plugin.data['groups']['Living room']['icon-exclusive'], true);
    assert.equal(plugin.data['config']['_all_']['icon'], 'volume.svg');
});

test('destroy cancels a running IP re-discovery: no late callback on a destroyed plugin', () => {
    const {plugin} = setup();
    discoveries.length = 0;
    let called = 0;

    plugin._discoverDeviceIp(() => called++);
    const discovery = discoveries[0];
    assert.equal(discovery.running, true);

    plugin.destroy();
    assert.equal(discovery.cancelled, true);
    assert.equal(discovery.handlers.size, 0, 'signal disconnected');
    discovery.finish({});
    assert.equal(called, 0);
});

test('a new re-discovery replaces the running one, a finished one is forgotten', () => {
    const {plugin} = setup();
    discoveries.length = 0;
    plugin._settings = {get_value: () => ({deep_unpack: () => ({})}), set_value: () => {}};
    let called = 0;

    plugin._discoverDeviceIp(() => called++);
    plugin._discoverDeviceIp(() => called++);
    assert.equal(discoveries[0].cancelled, true);

    discoveries[1].finish({});
    assert.equal(called, 1);
    assert.equal(plugin._discovery, null);
});

/** "Home" speaker group with two member speakers and one unrelated TV, all in one room */
function setupGroup() {
    devices.length = 0;
    const KITCHEN = 'b55e21c2d5e5a471623ea57f6e5fb024';
    const STUDY = '21984d3cc59675d4b9705827f4c40c58';
    const settings = {
        [KITCHEN]: {ip: '10.0.0.2', port: '8009', name: 'Kitchen', group: 'House', access: 'true'},
        [STUDY]: {ip: '10.0.0.3', port: '8009', name: 'Study', group: 'House', access: 'true'},
        'home': {ip: '10.0.0.2', port: '32184', name: 'Home', group: 'House', model: 'Google Cast Group', access: 'true'},
        'tv': {ip: '10.0.0.4', port: '8009', name: 'TV', group: 'House', access: 'true'},
    };
    const plugin = new Plugin('google-cast', 'google-cast', {}, '/x', settings, null);
    plugin.dataReady = () => {};
    plugin.preparePlugin();
    const [kitchen, study, home, tv] = devices;
    kitchen.groupMembers = [KITCHEN];
    study.groupMembers = [STUDY];
    home.groupMembers = [KITCHEN, STUDY];
    const ids = [KITCHEN, STUDY, 'home', 'tv'];
    return {plugin, kitchen, study, home, tv, ids};
}

const playing = (n) => ({mediaSessionId: n, playerState: 'PLAYING', title: 'T', artist: ''});

test('speaker group casting: next/previous/play-pause go to the group, not again to its members', () => {
    const {plugin, kitchen, study, home, tv, ids} = setupGroup();
    /* while the group casts, the members report the same playback */
    for (const d of [kitchen, study, home]) {
        d.report({volume: 0.1, app: MEDIA_APP}, playing(1));
    }
    tv.report({volume: 0.3, app: MEDIA_APP}, playing(5));

    plugin.nextGroup('House', ids);
    plugin.previousGroup('House', ids);
    plugin.playPauseGroup('House', ids);

    assert.deepEqual(home.commands, ['connect', 'next', 'previous', 'pause']);
    assert.deepEqual(tv.commands, ['connect', 'next', 'previous', 'pause'], 'unrelated device still controlled');
    assert.deepEqual(kitchen.commands, ['connect'], 'member skipped');
    assert.deepEqual(study.commands, ['connect'], 'member skipped');
});

test('speaker group idle: its members play on their own and are controlled directly', () => {
    const {plugin, kitchen, study, home, ids} = setupGroup();
    home.report({volume: 0.1});
    kitchen.report({volume: 0.1, app: MEDIA_APP}, playing(1));
    study.report({volume: 0.1});

    plugin.nextGroup('House', ids);
    assert.deepEqual(kitchen.commands, ['connect', 'next']);
    assert.deepEqual(home.commands, ['connect', 'next'], 'nothing to skip on an idle group, the device ignores it');
});

test('room volume: members get the level directly, the group is left out; alone the group is set', () => {
    const {plugin, kitchen, study, home, tv, ids} = setupGroup();
    for (const d of [kitchen, study, home, tv]) {
        d.report({volume: 0.1});
    }

    plugin.volumeGroup('House', ids, 0.4);
    assert.deepEqual(kitchen.commands, ['connect', 'volume:0.4']);
    assert.deepEqual(study.commands, ['connect', 'volume:0.4']);
    assert.deepEqual(tv.commands, ['connect', 'volume:0.4']);
    assert.deepEqual(home.commands, ['connect'], 'group would rescale the members again');

    plugin.volumeGroup('House', ['home', 'tv'], 0.2);
    assert.deepEqual(home.commands, ['connect', 'volume:0.2'], 'members not in the room -> the group volume is used');
});

test('icons: speaker group, speaker, other cast devices', () => {
    assert.equal(iconForModel('Google Cast Group'), 'speakers-group.svg');
    assert.equal(iconForModel('Google Nest Mini'), 'speaker.svg');
    assert.equal(iconForModel('Chromecast'), 'HueIcons/otherWatchingMovie.svg');
    assert.equal(iconForModel(undefined), 'HueIcons/otherWatchingMovie.svg');
});

test('speaker group casting: members show the track of the group, not their stale status text', () => {
    const {plugin, kitchen, study, home, tv} = setupGroup();
    const stale = {...MEDIA_APP, statusText: 'Casting: Old Song', hasMedia: false, transportId: ''};
    home.report({volume: 0.1, app: MEDIA_APP}, {...playing(1), title: 'New Song', artist: 'Band'});
    kitchen.report({volume: 0.1, app: stale});
    study.report({volume: 0.1});
    tv.report({volume: 0.3, app: stale});

    const label = plugin.data['devices']['home']['subname'];
    assert.equal(label, 'Spotify: New Song – Band');
    assert.equal(plugin.data['devices']['b55e21c2d5e5a471623ea57f6e5fb024']['subname'], label, 'member follows the group');
    assert.equal(plugin.data['devices']['21984d3cc59675d4b9705827f4c40c58']['subname'], '', 'idle member stays empty');
    assert.equal(plugin.data['devices']['tv']['subname'], 'Casting: Old Song', 'not a member: own status');
});

test('room and all rooms: one line of what plays, a casting group counted once', () => {
    const {plugin, kitchen, study, home, tv} = setupGroup();
    const stale = {...MEDIA_APP, statusText: 'Casting: Old Song', hasMedia: false, transportId: ''};
    home.report({volume: 0.1, app: MEDIA_APP}, {...playing(1), title: 'New Song', artist: 'Band'});
    kitchen.report({volume: 0.1, app: stale});
    study.report({volume: 0.1, app: stale});
    tv.report({volume: 0.3});
    assert.equal(plugin.data['groups']['House']['subname'], 'Spotify: New Song – Band');
    assert.equal(plugin.data['config']['_all_']['subname'], 'Spotify: New Song – Band');

    tv.report({volume: 0.3, app: MEDIA_APP}, {...playing(2), title: 'Movie', artist: ''});
    assert.equal(plugin.data['groups']['House']['subname'], 'Spotify: New Song – Band (+1)');
});

test('progress: a slider only for seekable media, the menu gets the position to move on from', () => {
    const {plugin, home, tv} = setupGroup();
    const track = {...playing(1), duration: 200, currentTime: 50, playbackRate: 1, updated: 7, supportedMediaCommands: 2 | 64};
    home.report({volume: 0.1, app: MEDIA_APP}, track);
    tv.report({volume: 0.3, app: MEDIA_APP}, {...playing(2), duration: null, currentTime: 3, playbackRate: 1, updated: 7});

    const d = plugin.data['devices']['home'];
    assert.ok(d['capabilities'].includes('progress'));
    assert.deepEqual([d['media_position'], d['media_duration'], d['media_rate'], d['media_time']], [50, 200, 1, 7]);
    assert.ok(! plugin.data['devices']['tv']['capabilities'].includes('progress'), 'live stream: no progress');

    home.report({volume: 0.1, app: MEDIA_APP}, {...track, playerState: 'PAUSED'});
    assert.equal(plugin.data['devices']['home']['media_rate'], 0, 'paused: not moving');

    plugin.seekSingle('home', 0.25);
    assert.equal(home.commands.at(-1), 'seek:50', '0..1 of the length');
    plugin.seekSingle('tv', 0.5);
    assert.ok(! tv.commands.some(c => c.startsWith('seek')), 'no length, no seek');
});
