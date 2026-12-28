'use strict';

import crypto from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import safe from '@cloudron/safetydance';
import { getMimeType } from './mime.js';
import sites from './sites.js';
import SurferError from './surfererror.js';

function absolutePath(root, filePath) {
    const resolved = path.resolve(path.join(root, filePath));
    if (!sites.contains(root, resolved)) return null;
    return resolved;
}

function isProtected(root, targetPath) {
    return sites.contains(path.resolve(root, '_admin'), targetPath);
}

function removeBasePath(root, filePath) {
    return filePath.slice(path.resolve(root).length);
}

function entryFromStat(root, filePath, fileName, stat) {
    return {
        isDirectory: stat.isDirectory(),
        isFile: stat.isFile(),
        atime: stat.atime,
        mtime: stat.mtime,
        ctime: stat.ctime,
        birthtime: stat.birthtime,
        size: stat.size,
        fileName: fileName,
        filePath: removeBasePath(root, filePath),
        mimeType: stat.isDirectory() ? null : getMimeType(fileName)
    };
}

function collectFiles(root, folderPath, recursive) {
    const list = safe.fs.readdirSync(folderPath);
    if (!list) throw new SurferError(SurferError.FS_ERROR, safe.error);

    const results = [];
    for (const file of list) {
        const filePath = path.resolve(folderPath, file);
        const stat = safe.fs.statSync(filePath);
        if (!stat) throw new SurferError(SurferError.FS_ERROR, safe.error);
        results.push(entryFromStat(root, filePath, file, stat));

        if (stat.isDirectory() && recursive) {
            const nested = collectFiles(root, filePath, recursive);
            for (const entry of nested) results.push(entry);
        }
    }

    return results;
}

async function rootFor(host, deployment) {
    return sites.rootForRequest(host, deployment);
}

async function transferRoots(host, deployment, sourceDeployment) {
    const destination = await rootFor(host, deployment);
    if (sourceDeployment == null || sourceDeployment === '') return { source: destination, destination };
    return { source: await sites.rootForName(sourceDeployment), destination: destination };
}

function uniquePath(targetPath) {
    if (safe.fs.existsSync(targetPath)) {
        const dir = path.dirname(targetPath);
        const ext = path.extname(targetPath);
        const base = path.basename(targetPath, ext);

        for (let i = 1; ; ++i) {
            const candidate = path.join(dir, `${base} (${i})${ext}`);
            if (!safe.fs.existsSync(candidate)) return candidate;
        }
    }

    return targetPath;
}

async function stat(host, deployment, filePath) {
    const root = await rootFor(host, deployment);
    const absoluteFilePath = absolutePath(root, filePath);
    if (!absoluteFilePath) throw new SurferError(SurferError.ACCESS_DENIED, 'Path not allowed');

    const fileStat = safe.fs.statSync(absoluteFilePath);
    if (!fileStat) throw new SurferError(SurferError.NOT_FOUND, safe.error);
    if (!fileStat.isDirectory() && !fileStat.isFile()) throw new SurferError(SurferError.INTERNAL_ERROR, 'unsupported type');

    const fileName = filePath === '/' ? '' : path.basename(absoluteFilePath);
    return {
        root: root,
        path: absoluteFilePath,
        stat: fileStat,
        entry: entryFromStat(root, absoluteFilePath, fileName, fileStat)
    };
}

async function list(host, deployment, filePath) {
    const info = await stat(host, deployment, filePath);
    const entries = info.stat.isDirectory() ? collectFiles(info.root, info.path, false) : [];
    return { ...info, entries: entries };
}

async function get(host, deployment, filePath, recursive) {
    const root = await rootFor(host, deployment);
    const absoluteFilePath = absolutePath(root, filePath);
    if (!absoluteFilePath) throw new SurferError(SurferError.ACCESS_DENIED, 'Path not allowed');

    const stat = safe.fs.statSync(absoluteFilePath);
    if (!stat) throw new SurferError(SurferError.NOT_FOUND, safe.error);

    console.log('get:', absoluteFilePath);

    if (!stat.isDirectory() && !stat.isFile()) throw new SurferError(SurferError.INTERNAL_ERROR, 'unsupported type');
    if (stat.isFile()) return { type: 'file', path: absoluteFilePath };

    return {
        type: 'directory',
        stat: entryFromStat(root, absoluteFilePath, '', stat),
        entries: collectFiles(root, absoluteFilePath, recursive)
    };
}

async function add(host, deployment, filePath, directory, uploadPath, mtime) {
    console.log('post:', filePath, mtime);

    const root = await rootFor(host, deployment);
    const absoluteFilePath = absolutePath(root, filePath);
    if (!absoluteFilePath || isProtected(root, absoluteFilePath)) throw new SurferError(SurferError.ACCESS_DENIED, 'Path not allowed');

    const existing = safe.fs.statSync(absoluteFilePath);
    if (!existing && safe.error && safe.error.code !== 'ENOENT') throw new SurferError(SurferError.FS_ERROR, safe.error);

    if (existing && directory) throw new SurferError(SurferError.ALREADY_EXISTS, 'name already exists');
    if (existing && existing.isDirectory()) throw new SurferError(SurferError.CONFLICT, 'cannot post on directories');

    if (directory) {
        if (!safe.fs.mkdirSync(absoluteFilePath, { recursive: true })) throw new SurferError(SurferError.FS_ERROR, safe.error);
        return;
    }

    if (!existing || existing.isFile()) {
        if (!safe.fs.mkdirSync(path.dirname(absoluteFilePath), { recursive: true })) throw new SurferError(SurferError.FS_ERROR, safe.error);
        const [copyError] = await safe(fs.copyFile(uploadPath, absoluteFilePath));
        if (copyError) throw new SurferError(SurferError.FS_ERROR, copyError);
        if (mtime && !safe.fs.utimesSync(absoluteFilePath, mtime, mtime)) throw new SurferError(SurferError.FS_ERROR, safe.error);
        return;
    }

    throw new SurferError(SurferError.INTERNAL_ERROR, 'unsupported type');
}

async function write(host, deployment, filePath, stream, mtime, overwrite) {
    const root = await rootFor(host, deployment);
    const absoluteFilePath = absolutePath(root, filePath);
    if (!absoluteFilePath || isProtected(root, absoluteFilePath)) throw new SurferError(SurferError.ACCESS_DENIED, 'Path not allowed');

    const existing = safe.fs.statSync(absoluteFilePath);
    if (existing && existing.isDirectory()) throw new SurferError(SurferError.ALREADY_EXISTS, 'Is directory');
    if (existing && !overwrite) throw new SurferError(SurferError.ALREADY_EXISTS, 'destination exists');

    const parentPath = path.dirname(absoluteFilePath);
    const parentStat = safe.fs.statSync(parentPath);
    if (!parentStat || !parentStat.isDirectory()) throw new SurferError(SurferError.CONFLICT, 'parent does not exist');

    const tempPath = path.join(parentPath, `.surfer-upload-${crypto.randomUUID()}`);
    const [pipeError] = await safe(pipeline(stream, createWriteStream(tempPath, { flags: 'wx' })));
    if (pipeError) {
        safe.fs.rmSync(tempPath, { force: true });
        throw new SurferError(SurferError.FS_ERROR, pipeError);
    }

    const current = safe.fs.statSync(absoluteFilePath);
    if (current && current.isDirectory()) {
        safe.fs.rmSync(tempPath, { force: true });
        throw new SurferError(SurferError.ALREADY_EXISTS, 'Is directory');
    }
    if (current && !overwrite) {
        safe.fs.rmSync(tempPath, { force: true });
        throw new SurferError(SurferError.ALREADY_EXISTS, 'destination exists');
    }

    if (!safe.fs.renameSync(tempPath, absoluteFilePath)) {
        safe.fs.rmSync(tempPath, { force: true });
        throw new SurferError(SurferError.FS_ERROR, safe.error);
    }
    if (mtime && !safe.fs.utimesSync(absoluteFilePath, mtime, mtime)) throw new SurferError(SurferError.FS_ERROR, safe.error);

    return { existed: !!existing };
}

async function move(host, deployment, sourceDeployment, oldFilePath, newFilePath, overwrite) {
    const roots = await transferRoots(host, deployment, sourceDeployment);
    const absoluteOldFilePath = absolutePath(roots.source, oldFilePath);
    if (!absoluteOldFilePath || isProtected(roots.source, absoluteOldFilePath)) throw new SurferError(SurferError.ACCESS_DENIED, 'Path not allowed');

    const absoluteNewFilePath = absolutePath(roots.destination, newFilePath);
    if (!absoluteNewFilePath || isProtected(roots.destination, absoluteNewFilePath)) throw new SurferError(SurferError.ACCESS_DENIED, 'Path not allowed');

    const oldStat = safe.fs.statSync(absoluteOldFilePath);
    if (!oldStat) throw new SurferError(SurferError.NOT_FOUND, safe.error);

    if (path.resolve(absoluteOldFilePath) === path.resolve(absoluteNewFilePath)) return { existed: true };
    if (oldStat.isDirectory() && sites.contains(absoluteOldFilePath, absoluteNewFilePath)) throw new SurferError(SurferError.CONFLICT, 'cannot move a folder into itself');
    if (sites.contains(absoluteNewFilePath, absoluteOldFilePath)) throw new SurferError(SurferError.CONFLICT, 'cannot overwrite a parent folder');

    const parentPath = path.dirname(absoluteNewFilePath);
    const parentStat = safe.fs.statSync(parentPath);
    if (!parentStat || !parentStat.isDirectory()) throw new SurferError(SurferError.CONFLICT, 'parent does not exist');

    let targetPath = absoluteNewFilePath;
    const existingNew = safe.fs.statSync(absoluteNewFilePath);
    let existed = !!existingNew;
    if (overwrite === false) {
        if (existingNew) throw new SurferError(SurferError.ALREADY_EXISTS, 'destination exists');
    } else if (overwrite === 'rename') {
        targetPath = uniquePath(absoluteNewFilePath);
        existed = false;
    } else if (existingNew) {
        const oldIsDirectory = oldStat.isDirectory();
        const newIsDirectory = existingNew.isDirectory();
        if (oldIsDirectory || newIsDirectory) {
            if (!safe.fs.rmSync(absoluteNewFilePath, { recursive: true, force: true })) throw new SurferError(SurferError.FS_ERROR, safe.error);
        }
    }

    if (!safe.fs.renameSync(absoluteOldFilePath, targetPath)) throw new SurferError(SurferError.FS_ERROR, safe.error);

    return { existed: existed };
}

async function copy(host, deployment, sourceDeployment, sources, destination) {
    const roots = await transferRoots(host, deployment, sourceDeployment);
    const absoluteDestination = absolutePath(roots.destination, destination);
    if (!absoluteDestination || isProtected(roots.destination, absoluteDestination)) throw new SurferError(SurferError.ACCESS_DENIED, 'Path not allowed');

    for (const sourceFilePath of sources) {
        const absoluteSource = absolutePath(roots.source, sourceFilePath);
        if (!absoluteSource || isProtected(roots.source, absoluteSource)) throw new SurferError(SurferError.ACCESS_DENIED, 'Path not allowed');

        const targetPath = uniquePath(path.join(absoluteDestination, path.basename(absoluteSource)));
        const [copyError] = await safe(fs.cp(absoluteSource, targetPath, { recursive: true }));
        if (copyError) throw new SurferError(SurferError.FS_ERROR, copyError.message);
    }
}

async function copyEntry(host, deployment, sourceDeployment, sourceFilePath, destinationFilePath, overwrite) {
    const roots = await transferRoots(host, deployment, sourceDeployment);
    const absoluteSource = absolutePath(roots.source, sourceFilePath);
    if (!absoluteSource || isProtected(roots.source, absoluteSource)) throw new SurferError(SurferError.ACCESS_DENIED, 'Path not allowed');

    const absoluteDestination = absolutePath(roots.destination, destinationFilePath);
    if (!absoluteDestination || isProtected(roots.destination, absoluteDestination)) throw new SurferError(SurferError.ACCESS_DENIED, 'Path not allowed');

    const sourceStat = safe.fs.statSync(absoluteSource);
    if (!sourceStat) throw new SurferError(SurferError.NOT_FOUND, safe.error);
    if (path.resolve(absoluteSource) === path.resolve(absoluteDestination)) throw new SurferError(SurferError.CONFLICT, 'source and destination are the same');
    if (sourceStat.isDirectory() && sites.contains(absoluteSource, absoluteDestination)) throw new SurferError(SurferError.CONFLICT, 'cannot copy a folder into itself');
    if (sites.contains(absoluteDestination, absoluteSource)) throw new SurferError(SurferError.CONFLICT, 'cannot overwrite a parent folder');

    const destinationParent = path.dirname(absoluteDestination);
    const parentStat = safe.fs.statSync(destinationParent);
    if (!parentStat || !parentStat.isDirectory()) throw new SurferError(SurferError.CONFLICT, 'parent does not exist');

    const existing = safe.fs.statSync(absoluteDestination);
    if (existing && !overwrite) throw new SurferError(SurferError.ALREADY_EXISTS, 'destination exists');
    if (existing) {
        if (!safe.fs.rmSync(absoluteDestination, { recursive: true, force: true })) throw new SurferError(SurferError.FS_ERROR, safe.error);
    }

    const [copyError] = await safe(fs.cp(absoluteSource, absoluteDestination, { recursive: true }));
    if (copyError) throw new SurferError(SurferError.FS_ERROR, copyError.message);

    return { existed: !!existing };
}

async function remove(host, deployment, filePath, recursive) {
    const root = await rootFor(host, deployment);
    const absoluteFilePath = absolutePath(root, filePath);
    if (!absoluteFilePath) throw new SurferError(SurferError.NOT_FOUND, 'Not found');
    if (isProtected(root, absoluteFilePath)) throw new SurferError(SurferError.ACCESS_DENIED, 'Path not allowed');

    const stat = safe.fs.statSync(absoluteFilePath);
    if (!stat) throw new SurferError(SurferError.NOT_FOUND, safe.error);

    if (stat.isDirectory() && !recursive) throw new SurferError(SurferError.ACCESS_DENIED, 'Is directory');

    if (!safe.fs.rmSync(absoluteFilePath, { recursive: true })) {
        console.error(safe.error);
        throw new SurferError(SurferError.FS_ERROR, 'Unable to remove');
    }
}

async function zipSources(host, deployment, filePaths) {
    const root = await rootFor(host, deployment);
    const absolutePaths = [];
    for (const filePath of filePaths) {
        const resolved = path.resolve(path.join(root, filePath));
        if (!sites.contains(root, resolved)) throw new SurferError(SurferError.ACCESS_DENIED, 'Path not allowed');
        absolutePaths.push(resolved);
    }
    return absolutePaths;
}

export default {
    stat,
    list,
    get,
    add,
    write,
    move,
    copy,
    copyEntry,
    remove,
    zipSources,
};
