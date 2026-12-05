import { getSession } from '../auth.js';

const DEFAULT_AUTH_REDIRECT = 'accountPage.html';

export function getCurrentTarget() {
    const file = window.location.pathname.split('/').pop() || 'index.html';
    return `${file}${window.location.search}${window.location.hash}`;
}

export function getNextParam() {
    return new URLSearchParams(window.location.search).get('next');
}

// Разрешает только относительный путь внутри папки со страницами.
// Защищает от open redirect: //evil.com, https://evil.com, javascript: и т.п.
export function safeNextPath(next, fallback = DEFAULT_AUTH_REDIRECT) {
    if (typeof next !== 'string') return fallback;

    const value = next.trim();
    if (!value) return fallback;
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return fallback;
    if (value.startsWith('//') || value.includes('\\')) return fallback;

    let url;
    try {
        url = new URL(value, window.location.href);
    } catch {
        return fallback;
    }

    if (url.origin !== window.location.origin) return fallback;

    const baseDir = window.location.pathname.replace(/[^/]*$/, '');
    if (!url.pathname.startsWith(baseDir)) return fallback;

    const relative = url.pathname.slice(baseDir.length);
    if (!relative || relative === 'loginPage.html') return fallback;

    return `${relative}${url.search}${url.hash}`;
}

export function loginUrl(next = getCurrentTarget()) {
    const url = new URL('loginPage.html', window.location.href);
    url.searchParams.set('mode', 'login');

    const target = safeNextPath(next, '');
    if (target) url.searchParams.set('next', target);

    return url;
}

export function redirectToLogin(next) {
    window.location.replace(loginUrl(next).toString());
}

export async function requireAuth({ next } = {}) {
    const session = await getSession();
    if (!session) {
        redirectToLogin(next);
        return null;
    }
    return session;
}

// Для страниц, доступных только гостю (loginPage.html): авторизованного
// пользователя сразу уводим на accountPage.html или на безопасный ?next=.
export async function requireGuest(redirectTo = DEFAULT_AUTH_REDIRECT) {
    const session = await getSession();
    if (session) {
        window.location.replace(safeNextPath(redirectTo, DEFAULT_AUTH_REDIRECT));
        return null;
    }
    return true;
}

// Защита закрытых страниц: прячет контент до проверки сессии и возвращает её.
// Если сессии нет, запускается редирект на loginPage.html?next=<текущая страница>.
export async function guardAuthenticatedPage({ next } = {}) {
    const content = document.getElementById('mainContent');
    const previousVisibility = content?.style.visibility ?? '';
    if (content) content.style.visibility = 'hidden';

    const session = await requireAuth({ next });
    if (!session) return null;

    if (content) content.style.visibility = previousVisibility;
    return session;
}
