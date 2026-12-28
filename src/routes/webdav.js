'use strict';

import crypto from 'node:crypto';
import path from 'node:path';
import safe from '@cloudron/safetydance';
import auth from '../auth.js';
import files from '../files.js';
import sites from '../sites.js';
import SurferError from '../surfererror.js';

const DAV_NS = 'DAV:';
const WEBDAV_PREFIX = '/_webdav';
const WEBDAV_METHODS = 'OPTIONS, PROPFIND, PROPPATCH, MKCOL, GET, HEAD, PUT, DELETE, COPY, MOVE, LOCK, UNLOCK';

function isWebdavPath(reqPath) {
    return reqPath === WEBDAV_PREFIX || reqPath.startsWith(WEBDAV_PREFIX + '/');
}

function parsePathname(pathname) {
    if (!isWebdavPath(pathname)) return null;
    if (pathname === WEBDAV_PREFIX || pathname === WEBDAV_PREFIX + '/') return { segments: [], filePath: '/' };

    const rawSegments = pathname.slice(WEBDAV_PREFIX.length + 1).split('/').filter(function (segment) { return segment.length > 0; });
    const segments = [];
    for (const rawSegment of rawSegments) {
        let decoded;
        try {
            decoded = decodeURIComponent(rawSegment);
        } catch {
            return null;
        }
        if (!decoded || decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\0')) return null;
        segments.push(decoded);
    }

    return { segments: segments, filePath: segments.length ? '/' + segments.join('/') : '/' };
}

function parseDestination(destHeader, baseOrigin) {
    if (!destHeader) return null;

    let destinationUrl;
    try {
        destinationUrl = new URL(destHeader, baseOrigin);
    } catch {
        return null;
    }

    return parsePathname(destinationUrl.pathname);
}

function escapeXml(value) {
    if (value == null) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function formatDate(date) {
    if (!date) return '';
    const value = date instanceof Date ? date : new Date(date);
    return value.toUTCString();
}

function formatISODate(date) {
    if (!date) return '';
    const value = date instanceof Date ? date : new Date(date);
    return value.toISOString();
}

function propFragment(isCollection, displayName, size, mtime, contentType) {
    const lastModified = mtime ? `<D:getlastmodified>${escapeXml(formatDate(mtime))}</D:getlastmodified>` : '';
    const creationDate = mtime ? `<D:creationdate>${escapeXml(formatISODate(mtime))}</D:creationdate>` : '';
    const resourceType = isCollection ? '<D:resourcetype><D:collection/></D:resourcetype>' : '<D:resourcetype/>';
    const contentLength = !isCollection && size != null ? `<D:getcontentlength>${escapeXml(String(size))}</D:getcontentlength>` : '';
    const contentTypeElement = !isCollection && contentType ? `<D:getcontenttype>${escapeXml(contentType)}</D:getcontenttype>` : '';
    const etag = !isCollection && size != null ? `<D:getetag>${escapeXml(`"${size}-${mtime ? mtime.getTime() : 0}"`)}</D:getetag>` : '';
    return `<D:prop>
    <D:displayname>${escapeXml(displayName)}</D:displayname>
    ${creationDate}
    ${lastModified}
    ${resourceType}
    ${contentLength}
    ${contentTypeElement}
    ${etag}
    <D:lockdiscovery/>
    <D:supportedlock>
      <D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry>
      <D:lockentry><D:lockscope><D:shared/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry>
    </D:supportedlock>
  </D:prop>
  <D:status>HTTP/1.1 200 OK</D:status>`;
}

function propfindResponse(href, isCollection, displayName, size, mtime, contentType) {
    const normalizedHref = isCollection && href && !href.endsWith('/') ? href + '/' : href;
    return `<D:response>
  <D:href>${escapeXml(normalizedHref)}</D:href>
  <D:propstat>
  ${propFragment(isCollection, displayName, size, mtime, contentType)}
  </D:propstat>
</D:response>`;
}

function sendXml(res, status, body) {
    res.status(status);
    res.set('Content-Type', 'application/xml; charset="utf-8"');
    res.send(body);
}

function statusForError(error, overrides) {
    if (error && error.reason && overrides && overrides[error.reason]) return overrides[error.reason];

    switch (error && error.reason) {
    case SurferError.BAD_FIELD:
        return 400;
    case SurferError.ACCESS_DENIED:
        return 403;
    case SurferError.NOT_FOUND:
        return 404;
    case SurferError.ALREADY_EXISTS:
    case SurferError.CONFLICT:
    case SurferError.BUSY:
        return 409;
    case SurferError.TOO_LARGE:
        return 413;
    default:
        return 500;
    }
}

function sendError(res, error, overrides) {
    if (res.headersSent) return;

    const status = statusForError(error, overrides);
    if (status >= 500) console.error('WebDAV request failed:', error);

    const messages = {
        400: 'Bad Request',
        403: 'Forbidden',
        404: 'Not Found',
        405: 'Method Not Allowed',
        409: 'Conflict',
        412: 'Precondition Failed',
        413: 'Payload Too Large',
        423: 'Locked',
    };
    res.status(status).send(messages[status] || 'Internal Server Error');
}

function methodNotAllowed(res) {
    res.set('Allow', WEBDAV_METHODS);
    res.status(405).send('Method Not Allowed');
}

async function handleOptions(req, res) {
    req.resume();
    res.set('DAV', '1, 2');
    res.set('Allow', WEBDAV_METHODS);
    res.status(200).end();
}

async function handlePropfind(req, res, host, pathInfo) {
    req.resume();

    const depthHeader = String(req.headers.depth || '').toLowerCase();
    if (depthHeader === 'infinity') {
        res.status(403).send('Forbidden');
        return;
    }
    const depth = depthHeader === '0' ? 0 : 1;

    const [error, result] = await safe(files.list(host, undefined, pathInfo.filePath));
    if (error) {
        sendError(res, error);
        return;
    }

    const entry = result.entry;
    const isCollection = result.stat.isDirectory();
    const displayName = entry.fileName || (pathInfo.segments.length ? pathInfo.segments[pathInfo.segments.length - 1] : '');
    const responses = [ propfindResponse(pathInfo.baseHref, isCollection, displayName, entry.size, entry.mtime, entry.mimeType) ];

    if (isCollection && depth >= 1) {
        const directoryHref = pathInfo.baseHref.endsWith('/') ? pathInfo.baseHref : pathInfo.baseHref + '/';
        for (const child of result.entries) {
            const childHref = directoryHref + encodeURIComponent(child.fileName) + (child.isDirectory ? '/' : '');
            responses.push(propfindResponse(childHref, child.isDirectory, child.fileName, child.size, child.mtime, child.mimeType));
        }
    }

    sendXml(res, 207, `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="${DAV_NS}">
${responses.join('\n')}
</D:multistatus>`);
}

async function handleGetHead(req, res, host, pathInfo) {
    const [error, info] = await safe(files.stat(host, undefined, pathInfo.filePath));
    if (error) {
        sendError(res, error);
        return;
    }
    if (!info.stat.isFile()) {
        methodNotAllowed(res);
        return;
    }

    res.set('Content-Type', info.entry.mimeType || 'application/octet-stream');
    res.set('Last-Modified', formatDate(info.entry.mtime));

    if (req.method === 'HEAD') {
        res.set('Accept-Ranges', 'bytes');
        res.set('Content-Length', String(info.stat.size));
        res.status(200).end();
        return;
    }

    res.sendFile(info.path, { dotfiles: 'allow' }, function (sendError) {
        if (!sendError || res.headersSent) return;
        res.status(sendError.status || 500).send(sendError.status === 404 ? 'Not Found' : 'Internal Server Error');
    });
}

async function handlePut(req, res, host, pathInfo) {
    if (pathInfo.filePath === '/') {
        req.resume();
        methodNotAllowed(res);
        return;
    }

    const [statError, existing] = await safe(files.stat(host, undefined, pathInfo.filePath));
    if (statError && statError.reason !== SurferError.NOT_FOUND) {
        req.resume();
        sendError(res, statError);
        return;
    }
    if (!statError && existing.stat.isDirectory()) {
        req.resume();
        methodNotAllowed(res);
        return;
    }

    const overwrite = req.headers['if-none-match'] !== '*';
    if (!statError && !overwrite) {
        req.resume();
        res.status(412).send('Precondition Failed');
        return;
    }

    let mtime = null;
    if (req.headers['last-modified']) {
        const parsed = new Date(req.headers['last-modified']);
        if (!Number.isNaN(parsed.getTime())) mtime = parsed;
    }

    const [writeError, result] = await safe(files.write(host, undefined, pathInfo.filePath, req, mtime, overwrite));
    if (writeError) {
        req.resume();
        const overrides = {};
        overrides[SurferError.ALREADY_EXISTS] = writeError.message === 'Is directory' ? 405 : 412;
        sendError(res, writeError, overrides);
        return;
    }

    res.status(result.existed ? 200 : 201).end();
}

async function handleMkcol(req, res, host, pathInfo) {
    req.resume();
    if (pathInfo.filePath === '/') {
        methodNotAllowed(res);
        return;
    }

    const parentPath = path.posix.dirname(pathInfo.filePath);
    const [parentError, parent] = await safe(files.stat(host, undefined, parentPath));
    if (parentError) {
        const overrides = {};
        overrides[SurferError.NOT_FOUND] = 409;
        sendError(res, parentError, overrides);
        return;
    }
    if (!parent.stat.isDirectory()) {
        res.status(403).send('Forbidden');
        return;
    }

    const [error] = await safe(files.add(host, undefined, pathInfo.filePath, true, '', null));
    if (error) {
        const overrides = {};
        overrides[SurferError.ALREADY_EXISTS] = 405;
        sendError(res, error, overrides);
        return;
    }

    res.status(201).end();
}

async function handleDelete(req, res, host, pathInfo) {
    req.resume();
    if (pathInfo.filePath === '/') {
        res.status(403).send('Forbidden');
        return;
    }

    const [error] = await safe(files.remove(host, undefined, pathInfo.filePath, true));
    if (error) {
        sendError(res, error);
        return;
    }

    res.status(200).end();
}

async function handleProppatch(req, res, host, pathInfo) {
    req.resume();
    const [error] = await safe(files.stat(host, undefined, pathInfo.filePath));
    if (error) {
        sendError(res, error);
        return;
    }

    const body = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="${DAV_NS}">
  <D:response>
    <D:href>${escapeXml(pathInfo.baseHref)}</D:href>
    <D:propstat>
      <D:prop/>
      <D:status>HTTP/1.1 403 Forbidden</D:status>
    </D:propstat>
  </D:response>
</D:multistatus>`;
    sendXml(res, 207, body);
}

function generateLockToken() {
    return `opaquelocktoken:${crypto.randomUUID()}`;
}

async function handleLock(req, res, pathInfo) {
    req.resume();
    const lockToken = generateLockToken();
    const body = `<?xml version="1.0" encoding="utf-8"?>
<D:prop xmlns:D="${DAV_NS}">
  <D:lockdiscovery>
    <D:activelock>
      <D:locktype><D:write/></D:locktype>
      <D:lockscope><D:exclusive/></D:lockscope>
      <D:depth>Infinity</D:depth>
      <D:owner/>
      <D:timeout>Second-3600</D:timeout>
      <D:locktoken>
        <D:href>${escapeXml(lockToken)}</D:href>
      </D:locktoken>
      <D:lockroot>
        <D:href>${escapeXml(pathInfo.baseHref)}</D:href>
      </D:lockroot>
    </D:activelock>
  </D:lockdiscovery>
</D:prop>`;
    res.status(200);
    res.set('Content-Type', 'application/xml; charset="utf-8"');
    res.set('Lock-Token', `<${lockToken}>`);
    res.send(body);
}

async function handleUnlock(req, res) {
    req.resume();
    const lockToken = req.headers['lock-token'];
    if (lockToken) res.set('Lock-Token', lockToken);
    res.status(204).end();
}

async function handleCopyMove(req, res, host, pathInfo) {
    req.resume();

    const destination = parseDestination(req.headers.destination, pathInfo.origin);
    if (!destination) {
        res.status(400).send('Bad Request');
        return;
    }
    if (pathInfo.filePath === '/' || destination.filePath === '/' || pathInfo.filePath === destination.filePath) {
        res.status(403).send('Forbidden');
        return;
    }

    const overwrite = req.headers.overwrite !== 'F' && req.headers.overwrite !== 'f';
    const [error, result] = req.method === 'COPY'
        ? await safe(files.copyEntry(host, undefined, undefined, pathInfo.filePath, destination.filePath, overwrite))
        : await safe(files.move(host, undefined, undefined, pathInfo.filePath, destination.filePath, overwrite));
    if (error) {
        const overrides = {};
        overrides[SurferError.ALREADY_EXISTS] = 412;
        sendError(res, error, overrides);
        return;
    }

    res.status(result.existed ? 204 : 201).end();
}

async function dispatch(req, res, host, pathInfo) {
    switch (req.method) {
    case 'OPTIONS':
        await handleOptions(req, res);
        return;
    case 'PROPFIND':
        await handlePropfind(req, res, host, pathInfo);
        return;
    case 'PROPPATCH':
        await handleProppatch(req, res, host, pathInfo);
        return;
    case 'GET':
    case 'HEAD':
        await handleGetHead(req, res, host, pathInfo);
        return;
    case 'PUT':
    case 'POST':
        await handlePut(req, res, host, pathInfo);
        return;
    case 'MKCOL':
        await handleMkcol(req, res, host, pathInfo);
        return;
    case 'DELETE':
        await handleDelete(req, res, host, pathInfo);
        return;
    case 'COPY':
    case 'MOVE':
        await handleCopyMove(req, res, host, pathInfo);
        return;
    case 'LOCK':
        await handleLock(req, res, pathInfo);
        return;
    case 'UNLOCK':
        await handleUnlock(req, res);
        return;
    default:
        req.resume();
        methodNotAllowed(res);
    }
}

async function webdavHandler(req, res) {
    const [authError, user] = await safe(auth.verifyWebdavUser(req));
    if (authError) console.error('WebDAV authentication failed:', authError);
    if (!user) {
        req.resume();
        res.set('WWW-Authenticate', 'Basic realm="Cloudron Surfer"');
        res.status(401).send('Unauthorized');
        return;
    }

    const pathInfo = parsePathname(req.path);
    if (!pathInfo) {
        req.resume();
        res.status(400).send('Bad Request');
        return;
    }

    const origin = req.protocol + '://' + req.get('host');
    pathInfo.baseHref = origin + req.path;
    pathInfo.origin = origin;

    const [error] = await safe(dispatch(req, res, sites.requestHost(req), pathInfo));
    if (error) {
        console.error('WebDAV request failed:', error);
        if (!res.headersSent) res.status(500).send('Internal Server Error');
    }
}

function install(app) {
    app.use(function (req, res, next) {
        if (!isWebdavPath(req.path)) return next();
        sites.run(req, function () {
            safe(webdavHandler(req, res)).then(function ([error]) {
                if (!error) return;
                console.error('WebDAV request failed:', error);
                if (!res.headersSent) res.status(500).send('Internal Server Error');
            });
        });
    });
}

export default { install };
