import { describe, it, before, after } from 'mocha';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import webdav from 'webdav-server';
import { SiteFileSystem } from '../webdav.js';

describe('WebDAV', function () {
    let root = '';
    let baseUrl = '';
    let server = null;

    before(function (done) {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'surfer-webdav-'));

        const webdavServer = new webdav.v2.WebDAVServer({ requireAuthentification: false });
        webdavServer.setFileSystem('/', new SiteFileSystem(() => root), function (success) {
            assert.equal(success, true);
        });

        const app = webdav.v2.extensions.express('/_webdav', webdavServer);
        server = http.createServer(app);
        server.listen(0, '127.0.0.1', function () {
            baseUrl = `http://127.0.0.1:${server.address().port}`;
            done();
        });
    });

    after(function (done) {
        server.close(function () {
            fs.rmSync(root, { recursive: true, force: true });
            done();
        });
    });

    function request(method, urlPath, headers = {}) {
        return new Promise(function (resolve, reject) {
            const req = http.request(baseUrl + urlPath, { method, headers }, function (res) {
                res.resume();
                res.on('end', function () { resolve({ status: res.statusCode }); });
            });
            req.on('error', reject);
            req.end();
        });
    }

    it('deletes a file', async function () {
        fs.writeFileSync(path.join(root, 'delete-me.txt'), 'bye');

        const response = await request('DELETE', '/_webdav/delete-me.txt');

        assert.equal(response.status, 200);
        assert.equal(fs.existsSync(path.join(root, 'delete-me.txt')), false);
    });

    it('deletes a directory recursively', async function () {
        fs.mkdirSync(path.join(root, 'folder'));
        fs.writeFileSync(path.join(root, 'folder', 'nested.txt'), 'nested');

        const response = await request('DELETE', '/_webdav/folder');

        assert.equal(response.status, 200);
        assert.equal(fs.existsSync(path.join(root, 'folder')), false);
    });

    it('moves onto an existing file when overwrite is allowed', async function () {
        fs.writeFileSync(path.join(root, 'source.txt'), 'new');
        fs.writeFileSync(path.join(root, 'target.txt'), 'old');

        const response = await request('MOVE', '/_webdav/source.txt', {
            Destination: `${baseUrl}/_webdav/target.txt`,
            Overwrite: 'T',
        });

        assert.equal(response.status, 204);
        assert.equal(fs.existsSync(path.join(root, 'source.txt')), false);
        assert.equal(fs.readFileSync(path.join(root, 'target.txt'), 'utf8'), 'new');
    });

    it('refuses to move onto an existing file without overwrite', async function () {
        fs.writeFileSync(path.join(root, 'source.txt'), 'new');
        fs.writeFileSync(path.join(root, 'target.txt'), 'old');

        const response = await request('MOVE', '/_webdav/source.txt', {
            Destination: `${baseUrl}/_webdav/target.txt`,
            Overwrite: 'F',
        });

        assert.equal(response.status, 412);
        assert.equal(fs.readFileSync(path.join(root, 'source.txt'), 'utf8'), 'new');
        assert.equal(fs.readFileSync(path.join(root, 'target.txt'), 'utf8'), 'old');
    });
});
