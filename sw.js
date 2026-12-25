/* =====================================================================
   Офлайн-режим навигатора (service worker)
   ---------------------------------------------------------------------
   После первого открытия сайт целиком сохраняется на телефоне и потом
   открывается без интернета: кабинеты, этажи, маршруты, столовые.
   Страница: даём серверу полторы секунды, потом открываем копию, если она есть.
   Нашлась новая версия — страница сама перезагрузится, пока её ещё не трогали.
   При самом первом открытии ждём сеть.
   Запросы к серверу Студент+ (workers.dev) не трогаем — их данные
   страница сама хранит у себя.
   Чтобы принудительно обновить кэш у всех — поменяйте номер версии.
   ===================================================================== */

const CACHE = 'stgau-nav-v18';
const PAGE = './index.html';   // запускатор (лёгкий)
const APP = './app-web.html';      // сам навигатор
const LEGACY = './app.html';
const CLASSIC = './app-classic.html';
const NETWORK_TIMEOUT = 3500;
const ROOT = new URL('./', self.location.href);
const ASSETS = new Set([
    './watermark.png', './intro-glow.mp4', './qr.js',
    './manifest.webmanifest', './icon-180.png', './favicon-48.png',
    './favicon.ico?v=3.0', './favicon-16.png?v=3.0', './favicon-32.png?v=3.0',
    './apple-touch-icon.png?v=3.0', './icon-192.png?v=3.0-2', './icon-512.png?v=3.0-2',
    './icon-maskable-192.png?v=3.0-2', './icon-maskable-512.png?v=3.0-2', './android-icon.png?v=3.0-2'
]);

// Сайт и зеркало могут занимать только один каталог на общем домене.
// Страницы имеют фиксированный ключ. Параметры запуска в CacheStorage не записываем.
function resource(url) {
    if (url.origin !== ROOT.origin || !url.pathname.startsWith(ROOT.pathname)) return null;
    const file = url.pathname.slice(ROOT.pathname.length);
    if (file === '' || file === 'index.html' || file === 'index') return PAGE;
    if (file === 'app-web.html' || file === 'app-web') return APP;
    if (file === 'app.html' || file === 'app') return LEGACY;
    if (file === 'app-classic.html' || file === 'app-classic') return CLASSIC;
    const asset = './' + file + url.search;
    return ASSETS.has(asset) ? asset : null;
}

function mayStore(res) {
    return !/\b(?:no-store|private)\b/i.test(res.headers.get('Cache-Control') || '');
}

async function download(key, signal) {
    const res = await fetch(key, { cache: 'no-cache', mode: 'same-origin', signal });
    if (res.status !== 200 || !res.url || resource(new URL(res.url)) !== key ||
        (!ASSETS.has(key) && !/^text\/html(?:\s*;|$)/i.test(res.headers.get('Content-Type') || ''))) {
        throw new Error('Не удалось проверить ' + key);
    }
    return clean(res);
}


// Cloudflare Pages укорачивает адреса (index.html → /, app.html → /app) перенаправлением.
// Ответ «после перенаправления» браузер не даёт показывать как страницу — поэтому храним его копию без этой пометки.
async function clean(res) {
    if (!res || !res.redirected) return res;
    return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers });
}

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE);
        const store = async (url, signal) => {
            const res = await download(url, signal);
            if (!mayStore(res)) throw new Error('Сервер запретил сохранить ' + url);
            await cache.put(url, res);
        };
        // Не вытесняем исправную версию без обеих страниц.
        await Promise.all([store(PAGE), store(APP)]);
        // Один лимит на всю необязательную часть, включая чтение тела ответа в cache.put.
        const controller = new AbortController();
        const downloads = [LEGACY, CLASSIC, ...ASSETS].map(url => store(url, controller.signal));
        await withTimeout(Promise.allSettled(downloads)).catch(() => controller.abort());
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(keys.filter(k => /^stgau-nav-v\d+$/.test(k) && k !== CACHE).map(k => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

// При белых списках запрос часто не падает, а висит — поэтому ждём не дольше таймаута
function withTimeout(promise) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), NETWORK_TIMEOUT);
        promise.then(
            res => { clearTimeout(timer); resolve(res); },
            err => { clearTimeout(timer); reject(err); }
        );
    });
}

// Запись и сверка продолжаются и после возврата сохранённой копии.
function serve(event, key) {
    const cache = caches.open(CACHE);
    const saved = cache.then(c => c.match(key));
    const network = download(key);
    let before;
    event.waitUntil(network.then(async res => {
        if (!mayStore(res)) return;
        const copy = res.clone();
        await (await cache).put(key, copy);
        if (!before) return;
        const [a, b] = await Promise.all([before.text(), res.clone().text()]);
        if (a === b) return;
        const clients = await self.clients.matchAll({ type: 'window' });
        clients.forEach(c => c.postMessage({ type: 'stgau-updated' }));
    }).catch(() => { /* Нет сети или места в кэше. */ }));

    return saved.then(async ready => {
        if (!ready) return network.catch(() => Response.error());
        if (!ASSETS.has(key)) {
            const fresh = await Promise.race([
                network.catch(() => null),
                new Promise(resolve => setTimeout(() => resolve(null), 1500))
            ]);
            if (fresh) return fresh;
            if (key !== PAGE) before = ready.clone();
        }
        return ready;
    });
}

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET' || request.headers.has('range') || request.headers.has('authorization')) return;
    const key = resource(new URL(request.url));
    if (key) event.respondWith(serve(event, key));
});
