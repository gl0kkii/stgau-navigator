// Локальный сервер собранного сайта для браузерных тестов.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.webmanifest': 'application/manifest+json',
    '.ico': 'image/x-icon',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.mp4': 'video/mp4',
};

function inside(root, file) {
    const relative = path.relative(root, file);
    return relative !== '' && relative !== '..'
        && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

module.exports = async function serve(port) {
    const root = await fs.promises.realpath(path.resolve(__dirname, '..', process.env.ROOT || 'deploy'));
    const server = http.createServer(async (request, response) => {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
            response.writeHead(405, { Allow: 'GET, HEAD' }).end();
            return;
        }

        let pathname;
        try {
            pathname = decodeURIComponent(request.url.split('?', 1)[0]);
        } catch {
            response.writeHead(400).end();
            return;
        }
        if (!pathname.startsWith('/')) {
            response.writeHead(400).end();
            return;
        }

        let file, stat;
        try {
            const requested = path.resolve(root, '.' + pathname);
            if (inside(root, requested)) {
                file = await fs.promises.realpath(requested);
                if (inside(root, file)) stat = await fs.promises.stat(file);
            }
        } catch { /* Путь отсутствует или недоступен. */ }
        if (!stat?.isFile()) {
            response.writeHead(404).end();
            return;
        }

        response.writeHead(200, {
            'Content-Type': types[path.extname(file)] || 'application/octet-stream',
            'Content-Length': stat.size,
            'X-Content-Type-Options': 'nosniff',
        });
        if (request.method === 'HEAD') {
            response.end();
            return;
        }
        const stream = fs.createReadStream(file);
        stream.on('error', () => response.destroy());
        response.on('close', () => stream.destroy());
        stream.pipe(response);
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(server));
    });
};
if (require.main === module) {
    module.exports(Number(process.env.PORT) || 8765).catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
