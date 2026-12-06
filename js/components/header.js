const NAV_ITEMS = [
    { href: 'matchPage.html', label: 'Подбор' },
    { href: 'friendsPage.html', label: 'Друзья' },
    { href: 'flockChat.html', label: 'Flock Chat' },
];

const DESKTOP_QUERY = '(min-width: 769px)';
let menuListenersBound = false;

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

function setMenuState(header, isOpen) {
    header.classList.toggle('navOpen', isOpen);

    const toggle = header.querySelector('.navToggle');
    if (toggle) {
        toggle.setAttribute('aria-expanded', String(isOpen));
        toggle.setAttribute('aria-label', isOpen ? 'Закрыть меню' : 'Открыть меню');
    }
}

function closeMenu(header) {
    if (header.classList.contains('navOpen')) {
        setMenuState(header, false);
    }
}

// Глобальные слушатели вешаем один раз на документ: сам <header> не пересоздаётся,
// при перерисовке шапки меняется только его innerHTML.
function bindMenuListeners() {
    if (menuListenersBound) return;
    menuListenersBound = true;

    document.addEventListener('click', (event) => {
        const header = document.querySelector('header');
        if (!header || !(event.target instanceof Element)) return;

        // Клик по кнопке обрабатывается её собственным обработчиком.
        if (event.target.closest('.navToggle')) return;

        // Переход по ссылке меню всегда закрывает панель.
        if (event.target.closest('.mobileNav a')) {
            closeMenu(header);
            return;
        }

        if (!header.contains(event.target)) {
            closeMenu(header);
        }
    });

    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;

        const header = document.querySelector('header');
        if (!header || !header.classList.contains('navOpen')) return;

        closeMenu(header);

        const toggle = header.querySelector('.navToggle');
        if (toggle) toggle.focus();
    });

    const desktop = window.matchMedia(DESKTOP_QUERY);
    const handleDesktopChange = () => {
        const header = document.querySelector('header');
        if (header) closeMenu(header);
    };

    if (typeof desktop.addEventListener === 'function') {
        desktop.addEventListener('change', handleDesktopChange);
    } else if (typeof desktop.addListener === 'function') {
        desktop.addListener(handleDesktopChange);
    }
}

export function renderHeader({ user = null, activePage = '' } = {}) {
    const header = document.querySelector('header');
    if (!header) return;

    header.innerHTML = `
        <div class="mobileNav" id="mobileNav">
            <div class="right-section">
                ${renderNavLinks(activePage)}
            </div>
            <div class="left-section">
                ${renderAccountLinks(user, activePage)}
            </div>
        </div>
        <div class="center-section">
            <img src="../img/flockLogo.png" alt="Логотип" class="logo">
            <a href="index.html">FLOCK</a>
        </div>
        <button class="navToggle" type="button" aria-controls="mobileNav" aria-expanded="false" aria-label="Открыть меню">
            <span></span>
            <span></span>
            <span></span>
        </button>
    `;

    // Шапка перерисовывается после восстановления сессии и при смене авторизации,
    // поэтому состояние меню сбрасываем и заново вешаем обработчик на новую кнопку.
    setMenuState(header, false);

    const toggle = header.querySelector('.navToggle');
    if (toggle) {
        toggle.addEventListener('click', () => {
            setMenuState(header, !header.classList.contains('navOpen'));
        });
    }

    bindMenuListeners();

    const logoutLink = header.querySelector('[data-action="logout"]');
    if (logoutLink) {
        logoutLink.addEventListener('click', (event) => {
            event.preventDefault();
            header.dispatchEvent(new CustomEvent('flock:logout', { bubbles: true }));
        });
    }
}
