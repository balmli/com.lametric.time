'use strict';

const { OAuth2Device } = require('homey-oauth2app');
const LametricClient = require('../../lib/LametricClient');

const IP_REFRESH_INTERVAL = 60 * 60 * 1000;

module.exports = class LametricDevice extends OAuth2Device {

    async onOAuth2Init() {
        await this._migrate();
        this.registerCapabilityListener('volume_set', value => this.onSetVolume(value));
        await this._cacheIcons();
        this.fetchDeviceState = true;
        this.addFetchTimeout(1);
    }

    async _migrate() {
        try {
            if (!this.hasCapability('volume_set')) {
                await this.addCapability('volume_set');
            }
        } catch (err) {
            this.log('Migration error', err);
        }
    }

    async _cacheIcons() {
        try {
            let results = await this.oAuth2Client.getIcons();
            this._icons = results.data.map(icon => ({
                image: icon.thumb.small,
                name: icon.title + ' (' + icon.code + ')',
                code: icon.code
            }));
        } catch (err) {
            this._icons = [];
            this.log('_cacheIcons error', err);
        }
    }

    getIcons() {
        return this._icons;
    }

    async onOAuth2Deleted() {
        this._deleted = true;
        this.clearFetchTimeout();
    }

    async onSettings(event) {
        if (event.changedKeys.includes('ip_address') ||
            event.changedKeys.includes('lifetime')) {
            delete this.lametricClient;
        }
    }

    getClient() {
        if (!this.lametricClient) {
            this.lametricClient = new LametricClient({
                ip: this.getSetting('ip_address'),
                api_key: this.getStoreValue('api_key'),
                lifetime: this.getSetting('lifetime'),
                log: this.log,
                i18n: this.homey.i18n
            });
        }
        return this.lametricClient;
    }

    async addFetchTimeout(seconds) {
        if (this._deleted) {
            return;
        }
        this.clearFetchTimeout();
        let interval = seconds;
        if (!interval) {
            interval = this.getSetting('poll_interval') || 30;
        }
        this.fetchTimeout = this.homey.setTimeout(() => this.fetchState(), 1000 * interval);
    }

    clearFetchTimeout() {
        if (this.fetchTimeout) {
            this.homey.clearTimeout(this.fetchTimeout);
            this.fetchTimeout = undefined;
        }
    }

    async fetchState() {
        if (this._deleted) {
            return;
        }
        try {
            this.clearFetchTimeout();
            if (this.fetchDeviceState) {
                await this.getClient().apiVersion();
                await this.getClient().deviceState();
                this.fetchDeviceState = false;
            }
            const volumeState = await this.getClient().getAudioState();
            this._volumeState = volumeState;
            const range = volumeState.volume_range.max - volumeState.volume_range.min;
            const volume = volumeState.volume / range;
            this.setCapabilityValue('volume_set', volume).catch(err => this.log('setting volume_set failed', err));
            await this._setAvailable();
        } catch (err) {
            this.log('fetchState error', err.message || err);
            if (LametricClient.isConnectionError(err)) {
                await this._setUnavailable(err);
                await this._refreshIpAddress();
            }
        } finally {
            this.addFetchTimeout();
        }
    }

    async _setAvailable() {
        if (!this.getAvailable()) {
            await this.setAvailable().catch(err => this.log('setAvailable failed', err));
        }
    }

    async _setUnavailable(err) {
        if (this.getAvailable()) {
            await this.setUnavailable(err.message).catch(err => this.log('setUnavailable failed', err));
        }
    }

    /**
     * The IP address comes from the LaMetric cloud when the device is added. If the clock
     * gets a new address from DHCP, look it up again (at most once an hour).
     */
    async _refreshIpAddress() {
        const now = Date.now();
        if (this._lastIpRefresh && now - this._lastIpRefresh < IP_REFRESH_INTERVAL) {
            return;
        }
        this._lastIpRefresh = now;
        try {
            const devices = await this.oAuth2Client.getDevices();
            const { id } = this.getData();
            const device = Array.isArray(devices) ? devices.find(d => d.id === id) : undefined;
            const ip = device && device.ipv4_internal;
            if (ip && ip !== this.getSetting('ip_address')) {
                this.log(`IP address changed from ${this.getSetting('ip_address')} to ${ip}`);
                await this.setSettings({ ip_address: ip });
                delete this.lametricClient;
                this.fetchDeviceState = true;
            }
        } catch (err) {
            this.log('Refreshing IP address failed', err.message || err);
        }
    }

    async onSetVolume(value) {
        try {
            this.clearFetchTimeout();
            if (this._volumeState) {
                const range = this._volumeState.volume_range.max - this._volumeState.volume_range.min;
                const volume = Math.max(Math.min(value * range, this._volumeState.volume_limit.max), this._volumeState.volume_limit.min);
                await this.getClient().updateAudioState({ volume });
            }
        } finally {
            this.addFetchTimeout();
        }
    }

};
