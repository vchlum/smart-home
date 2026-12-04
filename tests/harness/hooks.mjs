// Module loader hooks: run the REAL philipshue-desktopsync/plugin.js under node.
// gi:// and resource:// imports and the heavy GNOME modules are replaced by stubs (tests/harness/stubs).
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';

const STUBS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'stubs');
const EXT = path.resolve(STUBS, '../../../extension');

/* extension module (path relative to extension/) -> stub file */
const OVERRIDES = new Map([
    ['smarthome-panelmenu.js', 'panelmenu.mjs'],
    ['utils.js', 'utils.mjs'],
    ['screen-geometry.js', 'screen-geometry.mjs'],
    ['plugins/philipshue-bridge/api.js', 'bridge.mjs'],
    ['plugins/philipshue-desktopsync/track-cursor.js', 'streamers.mjs'],
    ['plugins/philipshue-desktopsync/sync-music.js', 'streamers.mjs'],
    ['plugins/philipshue-desktopsync/sync-screen.js', 'streamers.mjs'],
    ['screen-sync/media-watcher.js', 'media-watcher.mjs'],
    ['plugins/google-cast/api.js', 'google-cast-api.mjs'],
]);

export async function resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('gi://')) {
        return {url: pathToFileURL(path.join(STUBS, 'gi.mjs')).href + '?' + specifier.slice(5), shortCircuit: true};
    }
    if (specifier.startsWith('resource://')) {
        return {url: pathToFileURL(path.join(STUBS, 'main.mjs')).href, shortCircuit: true};
    }
    const r = await nextResolve(specifier, context);
    if (r.url.startsWith('file://')) {
        const rel = path.relative(EXT, fileURLToPath(r.url));
        const stub = OVERRIDES.get(rel);
        if (stub) {
            return {...r, url: pathToFileURL(path.join(STUBS, stub)).href, shortCircuit: true};
        }
    }
    return r;
}
