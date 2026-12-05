const NAV_ITEMS = [
    { href: 'matchPage.html', label: 'Подбор' },
    { href: 'friendsPage.html', label: 'Друзья' },
    { href: 'flockChat.html', label: 'Flock Chat' },
];

function renderNavLinks(activePage) {
    return NAV_ITEMS.map(({ href, label }) => {
        const isActive = href === activePage;
        const activeAttrs = isActive ? ' class="active" aria-current="page"' : '';
        return `<a href="${href}"${activeAttrs}>${label}</a>`;
    }).join('');
}

function renderAccountLinks(user, activePage) {
    if (!user) {
        return `
            <a href="loginPage.html?mode=login">Войти</a>
            <a href="loginPage.html?mode=register">Регистрация</a>
        `;
    }

    const accountActive = activePage === 'accountPage.html';
    const activeAttrs = accountActive ? ' class="active" aria-current="page"' : '';

    return `
        <a href="accountPage.html"${activeAttrs}>Аккаунт</a>
        <a href="index.html" data-action="logout">Выйти</a>
    `;
}

export function renderHeader({ user = null, activePage = '' } = {}) {
    const header = document.querySelector('header');
    if (!header) return;

    header.innerHTML = `
        <div class="right-section">
            ${renderNavLinks(activePage)}
        </div>
        <div class="center-section">
            <img src="../img/flockLogo.png" alt="Логотип" class="logo">
            <a href="index.html">FLOCK</a>
        </div>
        <div class="left-section">
            ${renderAccountLinks(user, activePage)}
        </div>
    `;

    const logoutLink = header.querySelector('[data-action="logout"]');
    if (logoutLink) {
        logoutLink.addEventListener('click', (event) => {
            event.preventDefault();
            header.dispatchEvent(new CustomEvent('flock:logout', { bubbles: true }));
        });
    }
}
