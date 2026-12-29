// Makes the copy of the map that is published: node tools/stamp.js public OUT
// It is public/ as it is, plus a version, worked out from the files. The page asks for its scripts with that version in the
// address, and sw.js gets the list of files to keep on the device.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const [from, out] = process.argv.slice(2);
if (!from || !out) { console.error('Usage: node tools/stamp.js public OUT'); process.exit(1); }

const sha = x => crypto.createHash('sha256').update(x).digest('hex');
const list = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? list(path.join(dir, e.name)) : path.join(dir, e.name)));
const files = list(from).map(f => path.relative(from, f).split(path.sep).join('/')).sort();
const read = f => fs.readFileSync(path.join(from, f));
const change = (text, what, by) => { const next = text.replace(what, by); if (next === text) throw new Error('Nothing to replace: ' + what); return next; };

const big = f => f === 'data/bay.pmtiles' || f.startsWith('data/dem/'); // kept piece by piece, as they are looked at
const shell = files.filter(f => !big(f) && !/(^sw\.js|LICENSE\.txt|OFL\.txt)$/.test(f));
const all = names => sha(names.map(f => f + ' ' + sha(read(f))).join('\n')).slice(0, 12);
const version = all(files), data = all(files.filter(big));

fs.cpSync(from, out, { recursive: true });
let page = change(read('index.html').toString(), '<html lang="en">', `<html lang="en" data-version="${version}">`);
page = change(page, /(<script src="|<link rel="stylesheet" href=")([^"]+)"/g, `$1$2?v=${version}"`);
fs.writeFileSync(path.join(out, 'index.html'), page);
const hashes = Object.fromEntries(shell.map(f => (f === 'index.html' ? ['', sha(page)] : [f, sha(read(f))])));
fs.writeFileSync(path.join(out, 'sw.js'), change(read('sw.js').toString(), 'const SET = null;', `const SET = ${JSON.stringify({ version, data, files: hashes })};`));
console.log(`Version ${version}: ${shell.length} files, ${Math.round(shell.reduce((n, f) => n + read(f).length, 0) / 1024)} KB to keep on the device`);
