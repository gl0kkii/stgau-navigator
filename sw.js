/* =====================================================================
   Офлайн-режим навигатора (service worker)
   ---------------------------------------------------------------------
   После первого открытия сайт целиком сохраняется на телефоне и потом
   открывается без интернета: кабинеты, этажи, маршруты, столовые.
   Страница: если копия уже есть, показываем её мгновенно и тихо проверяем сервер.
   Нашлась новая версия — страница сама перезагрузится, пока её ещё не трогали.
   При самом первом открытии ждём сеть.
   Запросы к серверу Студент+ (workers.dev) не трогаем — их данные
   страница сама хранит у себя.
   Чтобы принудительно обновить кэш у всех — поменяйте номер версии.
   ===================================================================== */

const CACHE = 'stgau-nav-v16';
const PAGE = './index.html';   // запускатор (лёгкий)
const APP = './app.html';      // сам навигатор
const NETWORK_TIMEOUT = 3500;

// Cloudflare Pages укорачивает адреса (index.html → /, app.html → /app) перенаправлением.
// Ответ «после перенаправления» браузер не даёт показывать как страницу — поэтому храним его копию без этой пометки.
async function clean(res) {
    if (!res || !res.redirected) return res;
    return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers });
}

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE);
        const icons = [
            './manifest.webmanifest', './icon-180.png', './favicon-48.png',
            './favicon.ico?v=3.0', './favicon-16.png?v=3.0', './favicon-32.png?v=3.0',
            './apple-touch-icon.png?v=3.0', './icon-192.png?v=3.0-2', './icon-512.png?v=3.0-2',
            './icon-maskable-192.png?v=3.0-2', './icon-maskable-512.png?v=3.0-2', './android-icon.png?v=3.0-2'
        ];
        const store = async (url, signal) => {
            const res = await fetch(url, { cache: 'no-cache', signal });
            if (!res.ok) throw new Error('Не удалось обновить ' + url);
            await cache.put(url, await clean(res));
        };
        // Не вытесняем исправную версию без обеих страниц.
        await Promise.all([store(PAGE), store(APP)]);
        // Один лимит на всю необязательную часть, включая чтение тела ответа в cache.put.
        const controller = new AbortController();
        const optional = ['./', './watermark.png', './intro-glow.mp4', './qr.js', ...icons];
        const downloads = optional.map(url => store(url, controller.signal));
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

// key — под каким именем храним копию: запускатор или навигатор
async function networkFirst(request, key) {
    const cache = await caches.open(CACHE);
    // no-cache: браузер переспрашивает сервер, а не берёт свою 10-минутную копию
    const network = fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' })
        .then(clean)
        .then(res => { if (res.ok) cache.put(key, res.clone()); return res; });
    // Копия уже есть: даём серверу 1,5 с прислать свежую версию (обычно это короткий ответ «не изменилось»),
    // не успел — открываем копию, а когда сеть ответит и там новее — сообщаем странице
    const ready = await clean((await cache.match(key)) || (key === PAGE && await cache.match('./')));
    if (ready) {
        const fresh = await Promise.race([network.then(r => (r.ok ? r : null), () => null), new Promise(r => setTimeout(() => r(null), 1500))]);
        if (fresh) return fresh;
        const old = ready.clone();
        network.then(async (res) => {
            if (!res.ok || key !== APP) return;
            const [a, b] = await Promise.all([old.text(), res.clone().text()]);
            if (a === b) return;
            const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
            clients.forEach(c => c.postMessage({ type: 'stgau-updated' }));
        }).catch(() => {});
        return ready;
    }
    try {
        return await withTimeout(network);
    } catch (err) {
        const saved = await clean((await cache.match(key)) || (key === PAGE && await cache.match('./')));
        if (saved) return saved;
        // Сохранённой копии ещё нет — ждём сеть сколько потребуется, не обрываем медленную загрузку
        return network.catch(() => Response.error());
    }
}

// Остальное (скрипт Telegram, картинки): отдаём из кэша сразу и тихо обновляем
async function assetRequest(event) {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(event.request);
    const update = fetch(event.request)
        .then(res => { if (res.ok || res.type === 'opaque') cache.put(event.request, res.clone()); return res; })
        .catch(() => cached || Response.error());
    if (cached) { event.waitUntil(update); return cached; }
    return update;
}

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return;   // запросы к серверу Студент+ — мимо кэша
    if (request.headers.has('range')) return;       // видео кусками (Range) кэш не отдаёт; заставка качает видео целиком через fetch

    if (request.mode === 'navigate') {
        // Перехватываем только запускатор и навигатор. Политика, страница Android и APK идут напрямую,
        // иначе их ответ попадёт в кэш запускатора и подменит следующую открытую страницу.
        const file = url.pathname.split('/').pop();
        if (file === 'app.html') event.respondWith(networkFirst(request, APP));
        else if (file === '' || file === 'index.html') event.respondWith(networkFirst(request, PAGE));
    } else if (url.origin === self.location.origin && url.pathname.endsWith('app.html')) {
        event.respondWith(networkFirst(request, APP));
    } else if (url.origin === self.location.origin || url.hostname === 'telegram.org') {
        event.respondWith(assetRequest(event));
    }
});
