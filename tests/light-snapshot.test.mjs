import test from 'node:test';
import assert from 'node:assert/strict';
import {snapshotLights, restoreBody} from '../extension/screen-sync/light-snapshot.js';

const lights = [
    {id: 'a', on: {on: true}, dimming: {brightness: 60}, color_temperature: {mirek: 370, mirek_valid: true}, color: {xy: {x: 0.5, y: 0.4}}},
    {id: 'b', on: {on: true}, dimming: {brightness: 30}, color_temperature: {mirek: null, mirek_valid: false}, color: {xy: {x: 0.2, y: 0.3}}},
    {id: 'c', on: {on: false}, dimming: {brightness: 10}},
    {id: 'd', on: {on: true}, gradient: {points: [{color: {xy: {x: 0.1, y: 0.1}}}]}, color: {xy: {x: 0.3, y: 0.3}}},
    {id: 'other', on: {on: true}},
];

test('snapshot keeps only the wanted lights', () => {
    const s = snapshotLights(lights, ['a', 'b', 'c', 'd']);
    assert.deepEqual(s.map((x) => x.id), ['a', 'b', 'c', 'd']);
});

test('colour precedence: gradient, valid mirek, xy', () => {
    const s = snapshotLights(lights, ['a', 'b', 'd']);
    assert.equal(s[0].mirek, 370);
    assert.equal(s[0].xy, undefined);
    assert.deepEqual(s[1].xy, {x: 0.2, y: 0.3});
    assert.equal(s[1].mirek, undefined);
    assert.equal(s[2].gradient.length, 1);
    assert.equal(s[2].xy, undefined);
});

test('missing input gives an empty snapshot', () => {
    assert.deepEqual(snapshotLights(undefined, ['a']), []);
    assert.deepEqual(snapshotLights(lights, []), []);
});

test('restore of an off light only switches it off', () => {
    const [c] = snapshotLights(lights, ['c']);
    assert.deepEqual(restoreBody(c, 500), {on: {on: false}, dynamics: {duration: 500}});
});

test('restore body of a coloured light', () => {
    const [b] = snapshotLights(lights, ['b']);
    const body = restoreBody(b);
    assert.equal(body.on.on, true);
    assert.equal(body.dimming.brightness, 30);
    assert.deepEqual(body.color.xy, {x: 0.2, y: 0.3});
    assert.equal(body.color_temperature, undefined);
    assert.equal(body.dynamics.duration, 800);
});
