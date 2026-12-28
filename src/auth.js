'use strict';

import crypto from 'crypto';
import safe from '@cloudron/safetydance';
import * as tegel from '@cloudron/tegel';

// OIDC session cookie, bearer token, or Authorization: Basic with a Cloudron username and app password.
const requireAuth = tegel.requireAnyAuth({ realm: 'Cloudron Surfer' });

const basicAuthCache = new Map();

async function verifyWebdavUser(req) {
    const header = req.headers && req.headers.authorization;
    if (!header) return null;

    const cacheKey = crypto.createHash('sha256').update(header).digest('hex');
    const cached = basicAuthCache.get(cacheKey);
    if (cached && cached.expires > Date.now()) return cached.user;

    const [error, user] = await safe(tegel.verifyBasicAuth(req));
    if (error) {
        console.error('WebDAV authentication failed:', error.message || error);
        return null;
    }
    if (!user || !user.username) return null;

    basicAuthCache.set(cacheKey, { expires: Date.now() + (60 * 1000), user: user });
    return user;
}

export default {
    requireAuth,
    verifyWebdavUser,
};
