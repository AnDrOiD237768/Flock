import { getSession } from '../auth.js';

function getCurrentTarget() {
    const file = window.location.pathname.split('/').pop() || 'index.html';
    return `${file}${window.location.search}${window.location.hash}`;
}

export function loginUrl(next = getCurrentTarget()) {
    const url = new URL('loginPage.html', window.location.href);
    if (next) url.searchParams.set('next', next);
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

export async function requireGuest(redirectTo = 'index.html') {
    const session = await getSession();
    if (session) {
        window.location.replace(redirectTo);
        return null;
    }
    return true;
}
