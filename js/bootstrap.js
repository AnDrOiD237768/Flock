import { renderHeader } from './components/header.js';
import { renderFooter } from './components/footer.js';

function getActivePage() {
    const file = window.location.pathname.split('/').pop();
    return file || 'index.html';
}

async function loadAuth() {
    try {
        return await import('./auth.js');
    } catch (error) {
        console.warn('[bootstrap] Модуль авторизации недоступен:', error);
        return null;
    }
}

async function handleLogout() {
    const auth = await loadAuth();
    if (!auth) return;

    const { error } = await auth.signOut();
    if (error) {
        console.error('[bootstrap] Не удалось выйти:', error);
        return;
    }

    window.location.href = 'index.html';
}

export async function initBootstrap() {
    const activePage = getActivePage();

    // Сначала рисуем каркас как для гостя, чтобы шапка и подвал
    // не зависели от загрузки Supabase.
    renderHeader({ user: null, activePage });
    renderFooter();

    document.addEventListener('flock:logout', handleLogout);

    const auth = await loadAuth();
    if (!auth) return;

    let session = null;
    try {
        session = await auth.getSession();
    } catch (error) {
        console.error('[bootstrap] Не удалось получить сессию:', error);
    }

    renderHeader({ user: session?.user ?? null, activePage });

    auth.onAuthStateChange((nextSession) => {
        renderHeader({ user: nextSession?.user ?? null, activePage });
    });
}

// Промис доступен страницам, которым нужно дождаться шапки/подвала и сессии.
export const bootstrapReady = initBootstrap();
