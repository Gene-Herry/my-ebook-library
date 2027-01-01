// Preview the static site without invoking the production R2 worker.
const fs = require('node:fs');
const http = require('node:http');
const { networkInterfaces } = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream');

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.epub': 'application/epub+zip',
};

// PDF.js can request a middle chunk or the end of a large PDF.
function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { start, end } : null;
}

function createLocalServer(root = path.resolve(__dirname, '..')) {
  const site = path.join(root, 'public');
  const data = path.join(root, 'dist/local/data');
  const index = path.join(data, 'books.json');
  // Only fixed routes and indexed files are public. Never mount the whole project.
  const routes = new Map([
    ['/', path.join(site, 'index.html')],
    ['/index.html', path.join(site, 'index.html')],
    ['/reader.html', path.join(site, 'reader.html')],
    ['/reader', path.join(site, 'reader.html')],
    ['/data/books.json', index],
  ]);
  for (const folder of ['css', 'js', 'lib']) {
    for (const file of fs.readdirSync(path.join(site, folder))) {
      if (/\.(js|css)$/.test(file)) routes.set('/' + folder + '/' + file, path.join(site, folder, file));
    }
  }
  for (const { filename, cover } of JSON.parse(fs.readFileSync(index, 'utf8'))) {
    if (path.basename(filename) !== filename || !/\.(epub|pdf)$/i.test(filename)) {
      throw new Error('Invalid filename in local index');
    }
    routes.set('/books/' + filename, path.join(root, 'books', filename));
    if (cover) {
      const name = path.basename(cover);
      routes.set('/data/covers/' + name, path.join(data, 'covers', name));
    }
  }

  return http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    }
    let file;
    try {
      file = routes.get(decodeURIComponent(req.url.split('?')[0]));
    } catch {
      return res.writeHead(400).end();
    }
    const stat = file && fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return res.writeHead(404).end();

    const { size } = stat;
    const headers = {
      'Content-Type': types[path.extname(file).toLowerCase()],
      'Cache-Control': 'no-store',
      'Accept-Ranges': 'bytes',
      'Content-Length': size,
    };
    let range;
    if (req.headers.range && req.method === 'GET') {
      range = byteRange(req.headers.range, size);
      if (!range) return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
      headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + size;
      headers['Content-Length'] = range.end - range.start + 1;
    }
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD') return res.end();
    pipeline(fs.createReadStream(file, range), res, (error) => {
      if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.warn(error.message);
    });
  });
}

// Bind only the chosen LAN interface. Avoid sharing books over other adapters.
function previewHost(args = process.argv.slice(2)) {
  if (args[0] !== '--lan') return '127.0.0.1';
  const addresses = Object.values(networkInterfaces()).flat()
    .filter(ip => ip.family === 'IPv4' && !ip.internal &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip.address))
    .map(ip => ip.address);
  if (!addresses.length) throw new Error('No private IPv4 address. Connect to the LAN first.');
  const address = args[1] || (addresses.length === 1 && addresses[0]);
  if (!addresses.includes(address)) {
    throw new Error('Specify --lan followed by one local address: ' + addresses.join(', '));
  }
  return address;
}

if (require.main === module) {
  const host = previewHost();
  for (const address of new Set(['127.0.0.1', host])) {
    const server = createLocalServer();
    server.listen(Number(process.env.PORT || 8788), address, () => {
      console.log('Preview at http://' + address + ':' + server.address().port + '/');
    });
  }
}

module.exports = { createLocalServer, previewHost };
