import { describe, it, before, after } from 'mocha';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import superagent from '@cloudron/superagent';
import common from './common.js';

describe('WebDAV', function () {
    const { setup, cleanup, url, filesDir, aliasDomain } = common;

    before(setup);
    after(cleanup);

    function authHeader(username, password) {
        return 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
    }

    function dav(method, davPath, options = {}) {
        const headers = { ...(options.headers || {}) };
        if (options.host) headers.Host = options.host;
        if (options.authorization !== false) headers.Authorization = options.authorization || authHeader('girish', 'password');

        const body = options.body == null ? null : Buffer.from(options.body);
        if (body) headers['Content-Length'] = String(body.byteLength);

        return new Promise(function (resolve, reject) {
            const req = http.request(new URL(`${url()}/_webdav${davPath}`), { method, headers }, function (res) {
                const chunks = [];
                res.on('data', function (chunk) { chunks.push(chunk); });
                res.on('end', function () {
                    const buffer = Buffer.concat(chunks);
                    resolve({ status: res.statusCode, headers: res.headers, text: buffer.toString('utf8') });
                });
            });
            req.on('error', reject);
            if (body) req.write(body);
            req.end();
        });
    }

    it('requires basic auth', async function () {
        const response = await dav('GET', '/', { authorization: authHeader('girish', 'nope') });

        assert.equal(response.status, 401);
        assert.match(response.headers['www-authenticate'], /^Basic realm="Cloudron Surfer"$/);
    });

    it('answers OPTIONS with WebDAV capabilities', async function () {
        const response = await dav('OPTIONS', '/');

        assert.equal(response.status, 200);
        assert.equal(response.headers.dav, '1, 2');
        assert.match(response.headers.allow, /PROPFIND/);
        assert.match(response.headers.allow, /MOVE/);
    });

    it('reports metadata and collections over PROPFIND', async function () {
        fs.writeFileSync(path.join(filesDir(), 'propfind.txt'), 'hello');
        fs.mkdirSync(path.join(filesDir(), 'propfind-dir'));

        const listing = await dav('PROPFIND', '/', { headers: { Depth: '1' } });
        assert.equal(listing.status, 207);
        assert.match(listing.text, /<D:href>http:\/\/localhost:\d+\/_webdav\/<\/D:href>/);
        assert.match(listing.text, /<D:href>http:\/\/localhost:\d+\/_webdav\/propfind\.txt<\/D:href>/);
        assert.match(listing.text, /<D:href>http:\/\/localhost:\d+\/_webdav\/propfind-dir\/<\/D:href>/);

        const file = await dav('PROPFIND', '/propfind.txt', { headers: { Depth: '0' } });
        assert.equal(file.status, 207);
        assert.match(file.text, /<D:getcontentlength>5<\/D:getcontentlength>/);
        assert.match(file.text, /<D:getcontenttype>text\/plain<\/D:getcontenttype>/);

        const missing = await dav('PROPFIND', '/missing.txt', { headers: { Depth: '0' } });
        assert.equal(missing.status, 404);
    });

    it('serves files with GET and HEAD including ranges', async function () {
        fs.writeFileSync(path.join(filesDir(), 'get.txt'), 'hello');

        const get = await dav('GET', '/get.txt');
        assert.equal(get.status, 200);
        assert.equal(get.text, 'hello');
        assert.match(get.headers['content-type'], /^text\/plain/);

        const head = await dav('HEAD', '/get.txt');
        assert.equal(head.status, 200);
        assert.equal(head.headers['content-length'], '5');
        assert.equal(head.text, '');

        const range = await dav('GET', '/get.txt', { headers: { Range: 'bytes=1-3' } });
        assert.equal(range.status, 206);
        assert.equal(range.text, 'ell');

        const directory = await dav('GET', '/propfind-dir');
        assert.equal(directory.status, 405);
    });

    it('handles encoded filenames', async function () {
        const fileName = 'Tâm Tình ? # +.txt';
        fs.writeFileSync(path.join(filesDir(), fileName), 'special');

        const get = await dav('GET', '/' + encodeURIComponent(fileName));
        assert.equal(get.status, 200);
        assert.equal(get.text, 'special');

        const listing = await dav('PROPFIND', '/', { headers: { Depth: '1' } });
        assert.equal(listing.status, 207);
        assert.ok(listing.text.includes('/_webdav/' + encodeURIComponent(fileName)));
    });

    it('creates and overwrites files with PUT', async function () {
        const create = await dav('PUT', '/put.txt', { body: 'hello' });
        assert.equal(create.status, 201);
        assert.equal(fs.readFileSync(path.join(filesDir(), 'put.txt'), 'utf8'), 'hello');

        const overwrite = await dav('PUT', '/put.txt', { body: 'updated' });
        assert.equal(overwrite.status, 200);
        assert.equal(fs.readFileSync(path.join(filesDir(), 'put.txt'), 'utf8'), 'updated');

        const createOnly = await dav('PUT', '/put.txt', { headers: { 'If-None-Match': '*' }, body: 'nope' });
        assert.equal(createOnly.status, 412);
        assert.equal(fs.readFileSync(path.join(filesDir(), 'put.txt'), 'utf8'), 'updated');

        const missingParent = await dav('PUT', '/missing/put.txt', { body: 'nope' });
        assert.equal(missingParent.status, 409);
    });

    it('creates collections with MKCOL', async function () {
        const create = await dav('MKCOL', '/collection');
        assert.equal(create.status, 201);
        assert.equal(fs.statSync(path.join(filesDir(), 'collection')).isDirectory(), true);

        const exists = await dav('MKCOL', '/collection');
        assert.equal(exists.status, 405);

        const missingParent = await dav('MKCOL', '/missing/collection');
        assert.equal(missingParent.status, 409);
    });

    it('deletes files and directories recursively', async function () {
        fs.writeFileSync(path.join(filesDir(), 'delete-me.txt'), 'bye');
        fs.mkdirSync(path.join(filesDir(), 'delete-dir'));
        fs.writeFileSync(path.join(filesDir(), 'delete-dir', 'nested.txt'), 'nested');

        const file = await dav('DELETE', '/delete-me.txt');
        assert.equal(file.status, 200);
        assert.equal(fs.existsSync(path.join(filesDir(), 'delete-me.txt')), false);

        const directory = await dav('DELETE', '/delete-dir');
        assert.equal(directory.status, 200);
        assert.equal(fs.existsSync(path.join(filesDir(), 'delete-dir')), false);

        const missing = await dav('DELETE', '/delete-me.txt');
        assert.equal(missing.status, 404);

        const root = await dav('DELETE', '/');
        assert.equal(root.status, 403);
    });

    it('moves files onto existing files when overwrite is allowed', async function () {
        fs.writeFileSync(path.join(filesDir(), 'move-source.txt'), 'new');
        fs.writeFileSync(path.join(filesDir(), 'move-target.txt'), 'old');

        const response = await dav('MOVE', '/move-source.txt', {
            headers: { Destination: `${url()}/_webdav/move-target.txt`, Overwrite: 'T' },
        });
        assert.equal(response.status, 204);
        assert.equal(fs.existsSync(path.join(filesDir(), 'move-source.txt')), false);
        assert.equal(fs.readFileSync(path.join(filesDir(), 'move-target.txt'), 'utf8'), 'new');

        fs.writeFileSync(path.join(filesDir(), 'move-source.txt'), 'new');
        const refused = await dav('MOVE', '/move-source.txt', {
            headers: { Destination: `${url()}/_webdav/move-target.txt`, Overwrite: 'F' },
        });
        assert.equal(refused.status, 412);
        assert.equal(fs.readFileSync(path.join(filesDir(), 'move-source.txt'), 'utf8'), 'new');
        assert.equal(fs.readFileSync(path.join(filesDir(), 'move-target.txt'), 'utf8'), 'new');

        const created = await dav('MOVE', '/move-source.txt', {
            headers: { Destination: `${url()}/_webdav/move-created.txt` },
        });
        assert.equal(created.status, 201);
        assert.equal(fs.readFileSync(path.join(filesDir(), 'move-created.txt'), 'utf8'), 'new');
    });

    it('copies files and directories', async function () {
        fs.writeFileSync(path.join(filesDir(), 'copy-source.txt'), 'copy');
        fs.mkdirSync(path.join(filesDir(), 'copy-dir'));
        fs.writeFileSync(path.join(filesDir(), 'copy-dir', 'nested.txt'), 'nested');

        const created = await dav('COPY', '/copy-source.txt', {
            headers: { Destination: `${url()}/_webdav/copy-target.txt` },
        });
        assert.equal(created.status, 201);
        assert.equal(fs.readFileSync(path.join(filesDir(), 'copy-source.txt'), 'utf8'), 'copy');
        assert.equal(fs.readFileSync(path.join(filesDir(), 'copy-target.txt'), 'utf8'), 'copy');

        fs.writeFileSync(path.join(filesDir(), 'copy-target.txt'), 'old');
        const overwritten = await dav('COPY', '/copy-source.txt', {
            headers: { Destination: `${url()}/_webdav/copy-target.txt`, Overwrite: 'T' },
        });
        assert.equal(overwritten.status, 204);
        assert.equal(fs.readFileSync(path.join(filesDir(), 'copy-target.txt'), 'utf8'), 'copy');

        const refused = await dav('COPY', '/copy-source.txt', {
            headers: { Destination: `${url()}/_webdav/copy-target.txt`, Overwrite: 'F' },
        });
        assert.equal(refused.status, 412);

        const directory = await dav('COPY', '/copy-dir', {
            headers: { Destination: `${url()}/_webdav/copied-dir` },
        });
        assert.equal(directory.status, 201);
        assert.equal(fs.readFileSync(path.join(filesDir(), 'copied-dir', 'nested.txt'), 'utf8'), 'nested');
    });

    it('handles PROPPATCH, LOCK and UNLOCK', async function () {
        fs.writeFileSync(path.join(filesDir(), 'props.txt'), 'props');

        const proppatch = await dav('PROPPATCH', '/props.txt', {
            headers: { 'Content-Type': 'application/xml' },
            body: '<?xml version="1.0"?><D:propertyupdate xmlns:D="DAV:"/>',
        });
        assert.equal(proppatch.status, 207);

        const lock = await dav('LOCK', '/props.txt', {
            headers: { 'Content-Type': 'application/xml' },
            body: '<?xml version="1.0"?><D:lockinfo xmlns:D="DAV:"/>',
        });
        assert.equal(lock.status, 200);
        assert.match(lock.headers['lock-token'], /^<opaquelocktoken:/);

        const unlock = await dav('UNLOCK', '/props.txt', {
            headers: { 'Lock-Token': lock.headers['lock-token'] },
        });
        assert.equal(unlock.status, 204);
    });

    it('protects the admin path and rejects traversal', async function () {
        const admin = await dav('PUT', '/_admin/secret.txt', { body: 'secret' });
        assert.equal(admin.status, 403);
        assert.equal(fs.existsSync(path.join(filesDir(), '_admin', 'secret.txt')), false);

        const traversal = await dav('GET', '/%2e%2e%2foutside.txt');
        assert.equal(traversal.status, 400);
    });

    it('selects the site root from the Host header', async function () {
        fs.writeFileSync(path.join(filesDir(), 'alias-default.txt'), 'default');
        const create = await superagent.post(`${url()}/api/sites`).send({ name: 'alpha', domain: aliasDomain });
        assert.equal(create.status, 201);
        fs.writeFileSync(path.join(filesDir(), '..', 'public-alpha', 'alias-file.txt'), 'alias');

        const response = await dav('GET', '/alias-file.txt', { host: aliasDomain });
        assert.equal(response.status, 200);
        assert.equal(response.text, 'alias');
    });
});
