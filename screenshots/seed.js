#!/usr/bin/env node
// Seeds the screenshot data directory used for the store images.
//
//   APP_DATA_DIR=$PWD/data/screenshots TZ=Europe/Berlin node screenshots/seed.js
//
// The server must be stopped. The seed wipes demo files, sites, history, and
// settings in that directory. It leaves the session store in place.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import database from '../src/database.js';
import domains from '../src/domains.js';
import history from '../src/history.js';
import settings from '../src/settings.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const expectedDataDir = path.join(root, 'data', 'screenshots');
const fixtures = path.join(root, 'screenshots', 'fixtures');

if (process.env.TZ !== 'Europe/Berlin') {
    console.error('Run the seed with TZ=Europe/Berlin so history times stay at 15:04.');
    process.exit(1);
}

if (!process.env.APP_DATA_DIR || path.resolve(process.env.APP_DATA_DIR) !== expectedDataDir) {
    console.error('Set APP_DATA_DIR to data/screenshots before running the seed.');
    process.exit(1);
}

const dataDir = expectedDataDir;
const publicDir = path.join(dataDir, 'public');
const dbPath = path.join(dataDir, 'db.sqlite');
const faviconFile = path.join(dataDir, 'favicon.png');

const images = [
    { name: 'coast.jpg', days: 8 },
    { name: 'cover.png', days: 2 },
    { name: 'diagram.png', days: 14 },
    { name: 'mark.svg', days: 5 },
];

const historyRows = [
    { days: 0, username: 'alex', name: 'Alex Chen', site: 'default', message: 'Publish the handbook' },
    { days: 1, username: 'alex', name: 'Alex Chen', site: 'docs', message: 'API reference' },
    { days: 2, username: 'alex', name: 'Alex Chen', site: 'handbook', message: 'Draft the style guide' },
    { days: 3, username: 'alex', name: 'Alex Chen', site: 'default', message: 'Build from commit abc' },
    { days: 5, username: 'sam', name: 'Sam Okafor', site: 'docs', message: 'Fix the nav' },
    { days: 8, username: 'alex', name: 'Alex Chen', site: 'default', message: 'First upload' },
];

function daysAgo(days) {
    return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

function atDaysAgo(days) {
    const date = new Date();
    date.setDate(date.getDate() - days);
    date.setHours(15, 4, 0, 0);
    return date.toISOString();
}

function resetDir(dir) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
}

function writeText(dir, name, contents, days) {
    const filePath = path.join(dir, name);
    fs.writeFileSync(filePath, contents);
    const when = daysAgo(days);
    fs.utimesSync(filePath, when, when);
}

function copyFixture(name, dir, days) {
    const filePath = path.join(dir, name);
    fs.copyFileSync(path.join(fixtures, 'images', name), filePath);
    const when = daysAgo(days);
    fs.utimesSync(filePath, when, when);
}

const indexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Handbook</title>
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <main>
    <h1>Handbook</h1>
    <p>Notes for publishing a static site.</p>
  </main>
</body>
</html>
`;

const styleCss = `body {
  margin: 0;
  font-family: sans-serif;
  color: #243044;
  background: #f7f4ef;
}

main {
  max-width: 40rem;
  margin: 4rem auto;
  padding: 0 1.5rem;
}
`;

const notFoundHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Page not found</title>
</head>
<body>
  <main>
    <h1>Page not found</h1>
    <p>That path is not in this site.</p>
  </main>
</body>
</html>
`;

const docsIndex = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Docs</title>
</head>
<body>
  <main>
    <h1>Docs</h1>
    <p>API reference for the public site.</p>
  </main>
</body>
</html>
`;

const referenceHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Reference</title>
</head>
<body>
  <main>
    <h1>Reference</h1>
    <p>Paths, headers, and response codes.</p>
  </main>
</body>
</html>
`;

const handbookIndex = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Handbook draft</title>
</head>
<body>
  <main>
    <h1>Handbook draft</h1>
    <p>Working copy before it is deployed to Default.</p>
  </main>
</body>
</html>
`;

const styleGuideHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Style guide</title>
</head>
<body>
  <main>
    <h1>Style guide</h1>
    <p>Type, color, and spacing for the handbook.</p>
  </main>
</body>
</html>
`;

fs.mkdirSync(dataDir, { recursive: true });
fs.copyFileSync(path.join(fixtures, 'favicon.png'), faviconFile);

await settings.init(dbPath, {
    faviconFile: faviconFile,
    faviconFallback: path.join(root, 'dist', 'logo.png'),
});
domains.init('localhost');
history.init();

resetDir(publicDir);
resetDir(path.join(dataDir, 'public-docs'));
resetDir(path.join(dataDir, 'public-handbook'));

writeText(publicDir, 'index.html', indexHtml, 3);
writeText(publicDir, 'style.css', styleCss, 3);
writeText(publicDir, '404.html', notFoundHtml, 6);
fs.mkdirSync(path.join(publicDir, 'images'));
for (const image of images) copyFixture(image.name, path.join(publicDir, 'images'), image.days);

writeText(path.join(dataDir, 'public-docs'), 'index.html', docsIndex, 1);
writeText(path.join(dataDir, 'public-docs'), 'reference.html', referenceHtml, 1);
writeText(path.join(dataDir, 'public-handbook'), 'index.html', handbookIndex, 2);
writeText(path.join(dataDir, 'public-handbook'), 'style-guide.html', styleGuideHtml, 2);

database.run(`DELETE FROM sites WHERE publicDir != 'public'`);
database.run(`INSERT INTO sites (domain, publicDir) VALUES ('docs.example.com', 'public-docs')`);
database.run(`INSERT INTO sites (domain, publicDir) VALUES ('handbook.example.com', 'public-handbook')`);

database.run('DELETE FROM history');
for (const row of historyRows) {
    database.run(
        'INSERT INTO history (at, username, name, message, site) VALUES (?, ?, ?, ?, ?)',
        [ atDaysAgo(row.days), row.username, row.name, row.message, row.site ]
    );
}

settings.load();
await settings.update({
    folderListingEnabled: true,
    title: 'Handbook',
    index: 'index.html',
    accessRestriction: '',
});

database.close();

console.log('Seeded data/screenshots');
console.log('Default images: ' + images.map(function (image) { return image.name; }).join(', '));
console.log('History rows: ' + historyRows.length);
