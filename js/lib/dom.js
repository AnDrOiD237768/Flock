export function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => {
        const entities = {
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#039;',
        };
        return entities[char];
    });
}

const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);

const URL_ATTRIBUTES = new Map([
    ['href', isSafeUrl],
    ['src', isSafeImageUrl],
    ['action', isSafeUrl],
    ['formaction', isSafeUrl],
    ['poster', isSafeImageUrl],
    ['xlink:href', isSafeUrl],
]);

export function isSafeUrl(value) {
    const url = String(value ?? '').trim();
    if (!url) return false;
    if (/[\\\u0000-\u001F]/.test(url)) return false;
    if (url.startsWith('//')) return false;

    try {
        return SAFE_LINK_PROTOCOLS.has(new URL(url, window.location.href).protocol);
    } catch {
        return false;
    }
}

export function isSafeImageUrl(value) {
    const url = String(value ?? '').trim();
    if (!url) return false;
    if (/[\\\u0000-\u001F]/.test(url)) return false;
    if (url.startsWith('//')) return false;
    if (/^\.\.?\//.test(url) || url.startsWith('/')) return true;

    return /^https?:\/\//i.test(url);
}

export function el(tagName, attributes = {}, ...children) {
    const node = document.createElement(tagName);

    for (const [key, value] of Object.entries(attributes)) {
        if (value === null || value === undefined || value === false) continue;

        const name = key.toLowerCase();
        const urlCheck = URL_ATTRIBUTES.get(name);

        if (key === 'class') {
            node.className = value;
        } else if (key === 'dataset') {
            Object.assign(node.dataset, value);
        } else if (key === 'text') {
            node.textContent = value;
        } else if (/^on[a-z]+$/.test(name)) {
            // Строковые обработчики (onclick="...") не поддерживаем: только функции.
            if (typeof value === 'function') {
                node.addEventListener(name.slice(2), value);
            }
        } else if (urlCheck) {
            const url = String(value ?? '').trim();
            if (url && urlCheck(url)) {
                node.setAttribute(key, url);
            }
        } else if (value === true) {
            node.setAttribute(key, '');
        } else {
            node.setAttribute(key, String(value));
        }
    }

    for (const child of children.flat(Infinity)) {
        if (child === null || child === undefined || child === false) continue;
        node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }

    return node;
}

export function debounce(fn, wait = 300) {
    let timer = null;

    return function debounced(...args) {
        clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), wait);
    };
}

export function toast(message, { type = 'info', duration = 3000 } = {}) {
    const node = document.createElement('div');
    node.className = 'flockToast';
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    node.textContent = String(message ?? '');

    const isError = type === 'error';
    const isWarn = type === 'warn';
    Object.assign(node.style, {
        position: 'fixed',
        right: '24px',
        bottom: '24px',
        zIndex: '9999',
        maxWidth: '360px',
        padding: '12px 18px',
        borderRadius: '8px',
        background: isError ? '#3A1414' : isWarn ? '#2A1E0E' : '#1A1A1A',
        color: isError ? '#FFB4B4' : isWarn ? '#F2D38A' : '#EAEAEA',
        border: `1px solid ${isError ? '#A33' : isWarn ? '#E5B567' : '#2EC56D'}`,
        fontFamily: 'Manrope, sans-serif',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
        transition: 'opacity 0.2s ease',
    });

    document.body.append(node);

    setTimeout(() => {
        node.style.opacity = '0';
        setTimeout(() => node.remove(), 200);
    }, duration);

    return node;
}
