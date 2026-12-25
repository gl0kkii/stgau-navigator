const { test, expect } = require('@playwright/test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const release = join(__dirname, '..');
const load = name => readFileSync(join(release, name));
test.use({ serviceWorkers:'block', reducedMotion:'reduce' });
for (const version of ['2.6','2.7','2.8','3.0','web']) {
    test('Выбор интерфейса при запуске ' + version, async ({ page, baseURL }) => {
        const base = new URL(baseURL);
        const html = [], checkout = [];
        await page.addInitScript(v => {
            if (v !== 'web') {
                Object.defineProperty(navigator,'userAgent',{ value:navigator.userAgent+' StgauNavApp/'+v });
                window.StgauApp={version:()=>v};
            }
            sessionStorage.setItem('stgau-intro-shown','1');
            localStorage.setItem('stgau-app-copy', 'previous-native-session');
            localStorage.setItem('stgau-app-copy-web', 'previous-browser-session');
            delete Navigator.prototype.serviceWorker;
        },version);
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.pathname === '/api/app-version') return route.fulfill({ json:{
                version:'3.1',minVersion:'2.6',notes:'Плавнее анимации', url:'https://github.com/gl0kkii/stgau-navigator/raw/main/stgau-navigator.apk'
            } });
            if (url.pathname.endsWith('.apk')) checkout.push(url.pathname);
            if (url.origin !== base.origin) return route.abort();
            if (/\/app(-web|-classic)?\.html$/.test(url.pathname)) {
                const name = url.pathname.split('/').pop();
                html.push(name);
                if (release) return route.fulfill({ body:load(name), contentType:'text/html; charset=utf-8' });
            }
            return route.continue();
        });
        await page.goto('index.html');
        await expect(page.locator('#plusCard')).toBeAttached();
        expect(html[0]).toBe(version==='web'?'app-web.html':'app.html');
        const other = version==='web'?'stgau-app-copy':'stgau-app-copy-web';
        expect(await page.evaluate(k=>localStorage.getItem(k),other)).toBe(version==='web'?'previous-native-session':'previous-browser-session');
        if (version!=='web') {
            await expect(page.locator('#updateBanner')).toBeVisible();
            await expect(page.locator('#appUpdateDialog')).not.toHaveAttribute('open','');
            await page.locator('#updateLater').click();
            await expect(page.locator('#updateBanner')).toBeHidden();
            await page.reload();
            await expect(page.locator('#plusCard')).toBeAttached();
            await expect(page.locator('#updateBanner')).toBeHidden();
            expect(html.every(h=>h==='app.html')).toBeTruthy();
        } else {
            expect(html.every(h=>h==='app-web.html')).toBeTruthy();
        }
        expect(checkout).toEqual([]);
    });
}
