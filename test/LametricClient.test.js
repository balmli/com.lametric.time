'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const LametricClient = require('../lib/LametricClient');

function listen(server) {
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function close(server) {
    if (server.closeAllConnections) {
        server.closeAllConnections();
    }
    return new Promise(resolve => server.close(() => resolve()));
}

function createClient(port, options = {}) {
    return new LametricClient({ ip: '127.0.0.1', port, api_key: 'key', log: () => {}, ...options });
}

describe('LametricClient', function () {

    let server;

    afterEach(async function () {
        if (server) {
            await close(server);
            server = undefined;
        }
    });

    it('parses a JSON response and sends basic auth', async function () {
        let auth;
        server = http.createServer((req, res) => {
            auth = req.headers.authorization;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ volume: 30, volume_range: { min: 0, max: 100 } }));
        });
        const port = await listen(server);
        const result = await createClient(port).get('/api/v2/device/audio');
        assert.equal(result.response.statusCode, 200);
        assert.equal(result.data.volume, 30);
        assert.equal(auth, `Basic ${Buffer.from('dev:key').toString('base64')}`);
    });

    it('sends a JSON body with PUT', async function () {
        let body;
        let contentType;
        server = http.createServer((req, res) => {
            contentType = req.headers['content-type'];
            const chunks = [];
            req.on('data', chunk => chunks.push(chunk));
            req.on('end', () => {
                body = JSON.parse(Buffer.concat(chunks).toString());
                res.writeHead(200);
                res.end('{}');
            });
        });
        const port = await listen(server);
        await createClient(port).updateAudioState({ volume: 42 });
        assert.equal(contentType, 'application/json');
        assert.deepEqual(body, { volume: 42 });
    });

    it('throws an error with the device message on a non-OK status', async function () {
        server = http.createServer((req, res) => {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ errors: [{ message: 'Bad thing' }] }));
        });
        const port = await listen(server);
        const client = createClient(port, { i18n: { __: (key, args) => `${key} ${args.statusCode} ${args.message}` } });
        await assert.rejects(client.next(), /errors.next_app 400 Bad thing/);
    });

    it('rejects with a connection error when the connection is refused', async function () {
        const probe = net.createServer();
        const port = await listen(probe);
        await close(probe);
        const err = await createClient(port).getAudioState().catch(e => e);
        assert.ok(LametricClient.isConnectionError(err), `unexpected error: ${err}`);
        assert.equal(err.code, 'ECONNREFUSED');
    });

    it('rejects with a connection error when the device resets the connection mid-response', async function () {
        server = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '1000' });
            res.write('{"volume":');
            setTimeout(() => req.socket.destroy(), 20);
        });
        const port = await listen(server);
        const err = await createClient(port).getAudioState().catch(e => e);
        assert.ok(LametricClient.isConnectionError(err), `unexpected error: ${err}`);
    });

    it('rejects with a timeout error when the device does not answer', async function () {
        server = http.createServer(() => {
            // never respond
        });
        const port = await listen(server);
        const err = await createClient(port, { timeout: 100 }).getAudioState().catch(e => e);
        assert.ok(LametricClient.isConnectionError(err), `unexpected error: ${err}`);
        assert.equal(err.code, 'TIMEOUT');
    });

    it('rejects with a connection error for a missing IP address', async function () {
        const client = new LametricClient({ ip: '', api_key: 'key', log: () => {} });
        const err = await client.getAudioState().catch(e => e);
        assert.ok(LametricClient.isConnectionError(err), `unexpected error: ${err}`);
    });

    it('uses the translated message for connection errors', async function () {
        const probe = net.createServer();
        const port = await listen(probe);
        await close(probe);
        const client = createClient(port, { i18n: { __: (key, args) => `${key} ${args.ip} ${args.code}` } });
        await assert.rejects(client.sendNotification({ text: 'hi' }), /errors.unreachable 127.0.0.1 ECONNREFUSED/);
    });
});
