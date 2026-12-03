// Stand-in for gi://GObject, gi://GLib, ... (selected by the query string of the module URL)
const lib = new URL(import.meta.url).search.slice(1);

/* GLib timers on the node event loop; tests may swap in a fake clock through globalThis.__clock */
const clock = () => globalThis.__clock;
let nextId = 1;
const real = new Map();

export const GLib = {
    PRIORITY_DEFAULT: 0,
    SOURCE_REMOVE: false,
    SOURCE_CONTINUE: true,
    timeout_add(prio, ms, fn) {
        if (clock()) {
            return clock().add(ms, fn);
        }
        const id = nextId++;
        const run = () => {
            if (fn()) {
                real.set(id, setTimeout(run, ms));
            } else {
                real.delete(id);
            }
        };
        real.set(id, setTimeout(run, ms));
        return id;
    },
    Source: {
        remove(id) {
            if (clock()) {
                return clock().remove(id);
            }
            clearTimeout(real.get(id));
            real.delete(id);
            return true;
        },
    },
    get_monotonic_time() {
        return (clock() ? clock().now() : performance.now()) * 1000;
    },
};

class GObjectObject {
    constructor(...args) {
        this._init(...args);
    }
    _init() {}
    connect(name, cb) {
        this._handlers ??= new Map();
        const id = (this._nextHandler = (this._nextHandler ?? 0) + 1);
        this._handlers.set(id, [name, cb]);
        return id;
    }
    disconnect(id) { this._handlers?.delete(id); }
    emit(name, ...args) {
        for (const [n, cb] of [...(this._handlers?.values() ?? [])]) {
            if (n === name) {
                cb(this, ...args);
            }
        }
    }
}

export const GObject = {
    Object: GObjectObject,
    ParamSpec: {string: () => null, int: () => null},
    ParamFlags: {READWRITE: 0},
    registerClass(a, b) {
        return b ?? a;
    },
};

export const Gio = {
    IOErrorEnum: {CANCELLED: 'cancelled', PENDING: 'pending', CLOSED: 'closed'},
    Cancellable: class {},
};

const libs = {GLib, GObject, Gio};
const mod = libs[lib] ?? new Proxy(function () {}, {get: (t, k) => (k === 'prototype' ? {} : undefined)});
export default mod;
