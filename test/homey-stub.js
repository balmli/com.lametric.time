'use strict';

// The 'homey' module only exists inside the Homey app runtime. Tests load a small
// stand-in so device code can be required and exercised with fakes.
const Module = require('node:module');
const path = require('node:path');

class SimpleClass {
    log() {}
    error() {}
}

const homey = {
    App: class App extends SimpleClass {},
    Driver: class Driver extends SimpleClass {},
    Device: class Device extends SimpleClass {},
    env: {},
    manifest: { drivers: [] },
};

const stubPath = path.join(__dirname, 'homey-stub-module.js');
require.cache[stubPath] = { id: stubPath, filename: stubPath, loaded: true, exports: homey };

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
    if (request === 'homey') {
        return stubPath;
    }
    return originalResolve.call(this, request, ...args);
};

module.exports = homey;
