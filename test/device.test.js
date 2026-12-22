'use strict';

require('./homey-stub');
const assert = require('node:assert/strict');
const LametricDevice = require('../drivers/lametric/device');
const LametricClient = require('../lib/LametricClient');

function connectionError() {
    const client = new LametricClient({ ip: '10.0.0.9', api_key: 'key' });
    return client._connectionError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'EHOSTUNREACH' } }));
}

function createDevice({ client, devices = [], ip = '10.0.0.9' } = {}) {
    const device = Object.create(LametricDevice.prototype);
    const settings = { ip_address: ip };
    device.available = true;
    device.timeouts = [];
    device.log = () => {};
    device.homey = {
        setTimeout: (fn, ms) => {
            device.timeouts.push(ms);
            return {};
        },
        clearTimeout: () => {},
    };
    device.getSetting = key => settings[key];
    device.setSettings = async values => Object.assign(settings, values);
    device.getData = () => ({ id: 1 });
    device.getAvailable = () => device.available;
    device.setAvailable = async () => { device.available = true; };
    device.setUnavailable = async message => {
        device.available = false;
        device.unavailableMessage = message;
    };
    device.setCapabilityValue = async () => {};
    device.oAuth2Client = { getDevices: async () => devices };
    device.lametricClient = client;
    device.settings = settings;
    return device;
}

describe('LametricDevice', function () {

    describe('onSetVolume', function () {
        it('rejects (instead of leaving an unhandled rejection) when the device is unreachable', async function () {
            const client = { updateAudioState: async () => { throw connectionError(); } };
            const device = createDevice({ client });
            device._volumeState = { volume_range: { min: 0, max: 100 }, volume_limit: { min: 0, max: 100 } };
            await assert.rejects(device.onSetVolume(0.5), /EHOSTUNREACH/);
            assert.equal(device.timeouts.length, 1, 'polling is rescheduled');
        });
    });

    describe('fetchState', function () {
        it('marks the device unavailable on connection errors and available again on success', async function () {
            let fail = true;
            const client = {
                apiVersion: async () => ({}),
                deviceState: async () => ({}),
                getAudioState: async () => {
                    if (fail) {
                        throw connectionError();
                    }
                    return { volume: 50, volume_range: { min: 0, max: 100 } };
                },
            };
            const device = createDevice({ client });
            device.fetchDeviceState = true;

            await device.fetchState();
            assert.equal(device.available, false);
            assert.match(device.unavailableMessage, /EHOSTUNREACH/);

            fail = false;
            await device.fetchState();
            assert.equal(device.available, true);
            assert.equal(device.timeouts.length, 2, 'polling continues after errors');
        });

        it('picks up a new IP address from the LaMetric cloud, at most once an hour', async function () {
            let calls = 0;
            const client = { getAudioState: async () => { throw connectionError(); } };
            const device = createDevice({ client, devices: [{ id: 1, ipv4_internal: '10.0.0.20' }] });
            const getDevices = device.oAuth2Client.getDevices;
            device.oAuth2Client.getDevices = async () => {
                calls++;
                return getDevices();
            };

            await device.fetchState();
            assert.equal(device.settings.ip_address, '10.0.0.20');
            assert.equal(device.lametricClient, undefined, 'client is recreated with the new IP');

            device.lametricClient = client;
            await device.fetchState();
            assert.equal(calls, 1);
        });

        it('keeps polling when the cloud lookup fails', async function () {
            const client = { getAudioState: async () => { throw connectionError(); } };
            const device = createDevice({ client });
            device.oAuth2Client.getDevices = async () => { throw new Error('cloud down'); };
            await device.fetchState();
            assert.equal(device.available, false);
            assert.equal(device.timeouts.length, 1);
        });
    });
});
