// Run: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    PRESETS, OFFICIAL, AREAS_VIDEO, presetFromSlider, srgbToLab, labToSrgb, deltaE,
    screenRectForPosition, trimeanRGB, BlackBarDetector, BLACK_BAR_MODES, BLACK_BAR_DEFAULT, channelColors, LabSmoother,
} from '../extension/screen-sync/huesync-model.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (±${tol})`);
const FRAME = 1000 / 60;

/* synthetic RGBA image */
function image(w, h, fill) {
    const px = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const c = fill(x, y); const i = (y * w + x) * 4;
        px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
    }
    return { pixels: px, width: w, height: h, rowstride: w * 4, nChannels: 4 };
}

/* ---------------------------- colour space ---------------------------- */
test('sRGB -> CIELAB matches reference values', () => {
    const white = srgbToLab([255, 255, 255]); near(white[0], 100, 0.01); near(white[1], 0, 0.01); near(white[2], 0, 0.01);
    const red = srgbToLab([255, 0, 0]); near(red[0], 53.24, 0.05, 'L'); near(red[1], 80.09, 0.1, 'a'); near(red[2], 67.20, 0.1, 'b');
    const grey = srgbToLab([128, 128, 128]); near(grey[0], 53.59, 0.05); near(Math.hypot(grey[1], grey[2]), 0, 0.01);
    assert.deepEqual(srgbToLab([0, 0, 0]).map((v) => Math.round(v * 1000) / 1000), [0, 0, 0]);
});

test('CIELAB -> sRGB round-trips every colour within 1 step', () => {
    for (let r = 0; r <= 255; r += 17) for (let g = 0; g <= 255; g += 17) for (let b = 0; b <= 255; b += 17) {
        const back = labToSrgb(srgbToLab([r, g, b]));
        assert.ok(Math.abs(back[0] - r) <= 1 && Math.abs(back[1] - g) <= 1 && Math.abs(back[2] - b) <= 1, `${[r, g, b]} -> ${back}`);
    }
});

/* ------------------------------- presets ------------------------------- */
test('slider: official presets at the icon-step centres, continuous in between', () => {
    assert.deepEqual(PRESETS.map((p) => [p.alphaL, p.alphaAB, p.compareThreshold]),
        [[0.005, 0.15, 5], [0.025, 0.30, 2], [0.07, 0.50, 1], [0.5, 0.5, 0]]);
    [[0.125, 0], [0.375, 1], [0.625, 2], [0.875, 3], [1, 3]].forEach(([v, i]) => {
        const p = presetFromSlider(v);
        near(p.alphaL, PRESETS[i].alphaL, 1e-12, `L @${v}`); near(p.alphaAB, PRESETS[i].alphaAB, 1e-12, `AB @${v}`);
        near(p.compareThreshold, PRESETS[i].compareThreshold, 1e-12, `dE @${v}`);
    });
    assert.equal(presetFromSlider(NaN).name, 'Moderate');
    near(presetFromSlider('0.375').alphaAB, 0.30, 1e-12);
    let prev = null;
    for (let v = 0; v <= 1.0001; v += 0.01) {
        const p = presetFromSlider(v);
        if (prev) assert.ok(p.alphaAB >= prev.alphaAB - 1e-12 && p.alphaL >= prev.alphaL - 1e-12, `not monotonic at ${v}`);
        prev = p;
    }
    /* below Subtle: colour up to 2x slower, brightness stays at Subtle */
    const z = presetFromSlider(0);
    near(-Math.log(1 - z.alphaAB), -Math.log(1 - 0.15) / 2, 1e-12); near(z.alphaL, 0.005, 1e-12);
});

/* ------------------------------- smoothing ------------------------------- */
const POLL = OFFICIAL.pollingIntervalMs;
function settled(sm, ch, rgb, preset) { sm.setTarget(ch, rgb); sm.step(0, preset); sm.commit(); }
/* drive like the engine: captures every capMs, output every FRAME */
function drive(sm, ms, capMs, preset, onFrame) {
    let t = 0, nextCap = capMs;
    while (t < ms) {
        const dt = Math.min(FRAME, ms - t); t += dt;
        const f = sm.step(dt, preset); if (onFrame) onFrame(t, f);
        if (t >= nextCap - 1e-9) { sm.commit(); nextCap += capMs; }
    }
}

test('one capture at the official polling interval moves by exactly the official alphas', () => {
    const p = PRESETS[1];
    const sm = new LabSmoother(); settled(sm, 1, [200, 60, 60], p);
    const from = srgbToLab([200, 60, 60]);
    sm.step(POLL, p); sm.setTarget(1, [60, 60, 200]);
    const to = sm._channels.get(1).target;
    sm.commit();
    const cur = sm._channels.get(1).smoothed;
    near(cur[0], from[0] + (to[0] - from[0]) * p.alphaL, 1e-6, 'L');
    near(cur[1], from[1] + (to[1] - from[1]) * p.alphaAB, 1e-6, 'a');
    near(cur[2], from[2] + (to[2] - from[2]) * p.alphaAB, 1e-6, 'b');
});

test('speed does not depend on the capture rate', () => {
    const run = (capMs) => { const sm = new LabSmoother(); settled(sm, 1, [220, 40, 40], PRESETS[1]); sm.setTarget(1, [40, 40, 220]); drive(sm, 1952, capMs, PRESETS[1]); return sm._channels.get(1).smoothed; };
    const a = run(61), b = run(30.5), c = run(122);
    for (const x of [b, c]) for (let k = 0; k < 3; k++) near(x[k], a[k], 0.05);
});

test('output glides between captures: no jump when a capture lands', () => {
    const sm = new LabSmoother(); settled(sm, 1, [220, 40, 40], PRESETS[3]);   /* Intense: biggest steps */
    sm.setTarget(1, [40, 40, 220]);
    let prev = null, maxJump = 0;
    drive(sm, 1000, 61, PRESETS[3], (t, f) => { if (prev) maxJump = Math.max(maxJump, ...[1, 2, 3].map((k) => Math.abs(f[0][k] - prev[k]))); prev = f[0]; });
    assert.ok(maxJump < 30, `largest 60 Hz step ${maxJump.toFixed(1)}`);
    const s = sm._channels.get(1); sm.step(1000, PRESETS[3]);
    for (let k = 0; k < 3; k++) near(s.out[k], s.smoothed[k], 1e-9, 'settles on the analysed colour');
});

test('colour follows fast, lightness slowly (the official "feel")', () => {
    const sm = new LabSmoother(); settled(sm, 1, [90, 20, 20], PRESETS[1]);       /* dark red */
    const start = sm._channels.get(1).out.slice();
    sm.setTarget(1, [120, 160, 255]);                                              /* bright blue */
    drive(sm, 1000, 61, PRESETS[1]);
    const s = sm._channels.get(1);
    const done = (k) => (s.out[k] - start[k]) / (s.target[k] - start[k]);
    assert.ok(done(1) > 0.95 && done(2) > 0.95, `colour only ${done(1).toFixed(2)} / ${done(2).toFixed(2)} of the way`);
    assert.ok(done(0) < 0.4, `lightness already ${done(0).toFixed(2)} of the way`);
});

test('lowest slider position: colour changes are gradual, over seconds', () => {
    const p = presetFromSlider(0);
    const sm = new LabSmoother(); settled(sm, 1, [40, 60, 220], p);
    const start = sm._channels.get(1).out.slice();
    sm.setTarget(1, [220, 50, 40]);
    const target = sm._channels.get(1).target;
    const frac = () => Math.hypot(sm._channels.get(1).out[1] - start[1], sm._channels.get(1).out[2] - start[2]) / Math.hypot(target[1] - start[1], target[2] - start[2]);
    drive(sm, 250, 61, p); const q = frac();
    drive(sm, 2750, 61, p); const later = frac();
    assert.ok(q < 0.35, `${q.toFixed(2)} of the colour change after 250 ms`);
    assert.ok(later > 0.9, `${later.toFixed(2)} after 3 s`);
});

test('dark scenes slow down to the DarkSmoothing alphas', () => {
    const p = PRESETS[3];   /* Intense: 0.5 / 0.5 */
    const sm = new LabSmoother(); settled(sm, 1, [80, 80, 80], p);
    sm.setDarkFade('slow');                                         /* every fade to dark at the official dark alphas */
    sm.step(POLL, p); sm.setTarget(1, [10, 10, 30]);                /* target L ~ 4: dark */
    const s = sm._channels.get(1), before = s.smoothed.slice();
    sm.commit();
    const t = s.target[0] / OFFICIAL.darknessThreshold;
    const aL = OFFICIAL.darkAlphaLFloor + (OFFICIAL.darkAlphaLCeiling - OFFICIAL.darkAlphaLFloor) * t;
    near(s.smoothed[0], before[0] + (s.target[0] - before[0]) * aL, 1e-6, 'dark L alpha');
    assert.ok(aL < 0.011, 'dark alpha should be tiny');
});

test('a stalled capture does not make the lamp lurch', () => {
    const p = PRESETS[1];
    const sm = new LabSmoother(); settled(sm, 1, [200, 60, 60], p);
    sm.step(5000, p); sm.setTarget(1, [60, 60, 200]); sm.commit();
    const s = sm._channels.get(1), from = srgbToLab([200, 60, 60]);
    const moved = (s.smoothed[1] - from[1]) / (s.target[1] - from[1]);
    near(moved, 1 - Math.pow(1 - p.alphaAB, 4), 1e-6, 'capped at 4 polling intervals');
});

test('changes smaller than ColorsCompareTreshold are ignored (anti-flicker)', () => {
    const p = PRESETS[1];   /* threshold 2 dE */
    const sm = new LabSmoother(); settled(sm, 1, [120, 100, 80], p);
    const t0 = sm._channels.get(1).target.slice();
    sm.setTarget(1, [121, 100, 80]);                               /* dE < 1 */
    assert.deepEqual(sm._channels.get(1).target, t0);
    sm.setTarget(1, [140, 100, 80]);                               /* dE > 2 */
    assert.notDeepEqual(sm._channels.get(1).target, t0);
    const q = new LabSmoother(); settled(q, 1, [120, 100, 80], PRESETS[3]); q.setTarget(1, [121, 100, 80]);
    assert.notDeepEqual(q._channels.get(1).target, t0, 'Intense (threshold 0) must accept every change');
});

test('near-grey colours lose their tint, saturated ones keep it; very dark is black', () => {
    const sm = new LabSmoother();
    settled(sm, 1, [130, 128, 126], PRESETS[3]);                  /* chroma ~1.5 -> white light */
    const g = sm.step(0, PRESETS[3])[0]; assert.ok(Math.abs(g[1] - g[2]) <= 1 && Math.abs(g[2] - g[3]) <= 1, `tinted grey ${g}`);
    settled(sm, 2, [200, 40, 40], PRESETS[3]);
    const r = sm.step(0, PRESETS[3]).find((x) => x[0] === 2); assert.ok(r[1] > 190 && r[2] < 60, `red changed ${r}`);
    settled(sm, 3, [1, 1, 1], PRESETS[3]);
    assert.deepEqual(sm.step(0, PRESETS[3]).find((x) => x[0] === 3).slice(1).map((v) => Math.round(v * 1000)), [0, 0, 0]);
});

test('output keeps fractions for 16-bit streaming', () => {
    const sm = new LabSmoother(); settled(sm, 1, [100, 50, 30], PRESETS[1]);
    sm.setTarget(1, [30, 50, 100]); drive(sm, 300, 61, PRESETS[1]);
    const f = sm.step(FRAME, PRESETS[1])[0];
    assert.ok(f.slice(1).some((v) => !Number.isInteger(v)), `${f}`);
});

/* --------------------------------- zones --------------------------------- */
test('lamp positions map to the official screen areas', () => {
    assert.deepEqual(screenRectForPosition({ x: -0.8, y: 0.8, z: -0.8 }), AREAS_VIDEO[13].screen);  /* left, at screen, low */
    assert.deepEqual(screenRectForPosition({ x: 0, y: 0.9, z: 0.9 }), AREAS_VIDEO[9].screen);      /* top centre */
    assert.deepEqual(screenRectForPosition({ x: 0.8, y: 0.8, z: 0 }), AREAS_VIDEO[6].screen);      /* right middle */
    assert.deepEqual(screenRectForPosition({ x: 0.8, y: -0.5, z: 0 }), AREAS_VIDEO[0].screen);     /* behind you, right: right half */
    assert.deepEqual(screenRectForPosition({ x: -0.8, y: -0.9, z: 0.5 }), AREAS_VIDEO[2].screen);  /* behind you, left: left half */
    const far = screenRectForPosition({ x: 3, y: 3, z: 3 }); assert.ok(Array.isArray(far) && far.length === 4, 'outside every box -> nearest');
});

test('trimean ignores small outliers (subtitles, cursor) unlike a plain mean', () => {
    const img = image(100, 50, (x, y) => (y >= 44 ? [255, 255, 255] : [200, 30, 30]));   /* 12 % white rows */
    const t = trimeanRGB(img, [0, 100, 0, 50]);
    near(t[0], 200, 1); near(t[1], 30, 1); near(t[2], 30, 1);
});

test('trimean reads at most maxSamples pixels', () => {
    let reads = 0;
    const img = image(400, 300, () => [10, 20, 30]);
    const px = img.pixels; img.pixels = new Proxy(px, { get: (o, k) => { if (typeof k === 'string' && /^\d+$/.test(k)) reads++; return o[k]; } });
    trimeanRGB(img, [0, 400, 0, 300], 1000);
    assert.ok(reads / 3 <= 1100, `${reads / 3} pixels read`);
});

test('black bars (robust): trusted after a stable window, kept through fades and dark scenes, dropped at once', () => {
    const W = 128, H = 72, bar = 9;
    const letterbox = image(W, H, (x, y) => (y < bar || y >= H - bar ? [0, 0, 0] : [90, 120, 200]));
    const full = image(W, H, () => [90, 120, 200]);
    const black = image(W, H, () => [0, 0, 0]);
    const dark = image(W, H, (x, y) => (y >= 30 && y <= 40 ? [120, 120, 120] : [3, 3, 3]));
    const none = [0, W, 0, H], crop = [0, W, bar, H - bar];
    const d = new BlackBarDetector('robust', 1000, 5);
    let t = 0;
    for (let i = 0; i < 8; i++, t += 100) assert.deepEqual(d.update(letterbox, t), none, 'cropped too early');
    assert.deepEqual(d.update(letterbox, t), crop); t += 100;
    for (let i = 0; i < 30; i++, t += 100) assert.deepEqual(d.update(black, t), crop, 'fade to black');
    for (let i = 0; i < 5; i++, t += 100) assert.deepEqual(d.update(dark, t), crop, 'dark scene');
    assert.deepEqual(d.update(letterbox, t), crop, 'letterbox again'); t += 100;
    assert.deepEqual(d.update(full, t), none, 'must stop cropping as soon as one frame has content there'); t += 100;
    const pillar = image(W, H, (x) => (x < 16 || x >= W - 16 ? [0, 0, 0] : [200, 60, 30]));
    const p = new BlackBarDetector('robust', 1000, 5);
    for (let i = 0; i < 9; i++, t += 100) p.update(pillar, t);
    assert.deepEqual(p.update(pillar, t), [16, W - 16, 0, H], 'pillarbox');
    const q = new BlackBarDetector('robust', 1000, 5);
    for (let i = 0; i < 20; i++, t += 100) assert.deepEqual(q.update(black, t), none, 'an all-black frame is not a letterbox');
});

test('black bars (robust): subtitles drawn inside the lower bar keep the crop', () => {
    const W = 128, H = 72, bar = 9;
    const img = image(W, H, (x, y) => (y >= H - 6 && y <= H - 4 && x >= 40 && x <= 88 ? [240, 240, 240]
        : y < bar || y >= H - bar ? [0, 0, 0] : [90, 120, 200]));
    const d = new BlackBarDetector('robust', 1000, 5);
    let t = 0;
    for (let i = 0; i < 9; i++, t += 100) d.update(img, t);
    assert.deepEqual(d.update(img, t), [0, W, bar, H - bar]);
});

test('channel colours: lamps behind you follow their half of the screen', () => {
    const img = image(128, 72, (x) => (x < 64 ? [20, 40, 230] : [230, 30, 20]));
    const out = channelColors(img, [{ id: 1, position: { x: -0.8, y: -0.5, z: 0 } }, { id: 2, position: { x: 0.8, y: -0.5, z: 0 } }], [0, 128, 0, 72]);
    assert.equal(out[0][0], 1); assert.ok(out[0][1][2] > 200, `left lamp ${out[0][1]}`);
    assert.equal(out[1][0], 2); assert.ok(out[1][1][0] > 200, `right lamp ${out[1][1]}`);
});

/* ------------------------------ engine + model ------------------------------ */

test('black bars (robust): noise and a logo in the bar do not lose the crop, symmetric bars', () => {
    const W = 128, H = 72, bar = 9;
    /* one bright pixel per line in the tested middle band (noise / logo): <= 5 % of the line */
    const noisy = image(W, H, (x, y) => (y < bar && x === 60 ? [200, 200, 200]
        : y < bar || y >= H - bar ? [0, 0, 0] : [90, 120, 200]));
    const d = new BlackBarDetector('robust', 1000, 5);
    let t = 0;
    for (let i = 0; i < 9; i++, t += 100) d.update(noisy, t);
    assert.deepEqual(d.update(noisy, t), [0, W, bar, H - bar]);
    /* a bar only above: the symmetric model crops both sides by the larger bar */
    const top = image(W, H, (x, y) => (y < bar ? [0, 0, 0] : [90, 120, 200]));
    const e = new BlackBarDetector('robust', 1000, 5);
    for (let i = 0; i < 9; i++, t += 100) e.update(top, t);
    assert.deepEqual(e.update(top, t), [0, W, bar, H - bar], 'one-sided: the larger side counts, both are cropped');
});

test('black bars (official): the Hue Sync for PC behaviour is kept', () => {
    const W = 128, H = 72, bar = 9;
    const letterbox = image(W, H, (x, y) => (y < bar || y >= H - bar ? [0, 0, 0] : [90, 120, 200]));
    const noisy = image(W, H, (x, y) => (y < bar && x === 60 ? [200, 200, 200]
        : y < bar || y >= H - bar ? [0, 0, 0] : [90, 120, 200]));
    const none = [0, W, 0, H];
    const d = new BlackBarDetector('official');
    /* crops only once the 200-frame history is full ... */
    for (let i = 0; i < 199; i++) assert.deepEqual(d.update(letterbox, i * 16), none);
    assert.deepEqual(d.update(letterbox, 200 * 16), [0, W, bar, H - bar]);
    /* ... and one noisy line in the history is enough to lose that bar (strict black test) */
    const n = new BlackBarDetector('official');
    for (let i = 0; i < 201; i++) n.update(noisy, i * 16);
    assert.deepEqual(n.update(noisy, 202 * 16), [0, W, 0, H - bar], 'the top bar is not found, the bottom one is');
});

test('black bars: modes, default, and switching a running detector', () => {
    assert.deepEqual(BLACK_BAR_MODES, ['robust', 'official']);
    assert.equal(BLACK_BAR_DEFAULT, 'robust');
    const W = 128, H = 72, bar = 9;
    const letterbox = image(W, H, (x, y) => (y < bar || y >= H - bar ? [0, 0, 0] : [90, 120, 200]));
    const d = new BlackBarDetector('nonsense', 1000, 5);          /* unknown mode: the default */
    let t = 0;
    for (let i = 0; i < 10; i++, t += 100) d.update(letterbox, t);
    assert.deepEqual(d.update(letterbox, t), [0, W, bar, H - bar]);
    d.setMode('official');                                       /* switching starts from scratch */
    assert.deepEqual(d.update(letterbox, t + 100), [0, W, 0, H]);
});
