import '../bootstrap.js';
import { supabase, isSupabaseConfigured } from '../supabase.js';
import { debounce, toast } from '../lib/dom.js';

const DEFAULT_AVATAR = '../img/playerAvatar.svg';

const LANGUAGE_LABELS = {
    ru: 'Русский',
    en: 'English',
    es: 'Español',
    de: 'Deutsch',
    fr: 'Français',
};

const elements = {
    template: document.getElementById('playerCardTemplate'),
    playersList: document.getElementById('playersList'),
    playersEmpty: document.getElementById('playersEmpty'),
    gameCheckboxes: document.querySelectorAll('#filters [data-filter="game"]'),
    decencyCheckboxes: document.querySelectorAll('#filters [data-filter="decency"]'),
    languageCheckboxes: document.querySelectorAll('#filters [data-filter="language"]'),
};

const state = {
    gamesBySlug: new Map(),
};

function formatDecency(value) {
    const score = Number(value);
    if (!Number.isFinite(score)) return '0';

    return String(Math.trunc(score)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function setAvatar(img, url) {
    if (!img) return;

    const isValid = /^https?:\/\//i.test(url)
        || /^\.\.?\//.test(url)
        || url.startsWith('/');
    const source = isValid ? String(url).trim() : DEFAULT_AVATAR;

    img.onerror = () => {
        img.onerror = null;
        img.src = DEFAULT_AVATAR;
    };
    img.src = source;
}

async function loadGames() {
    if (!isSupabaseConfigured()) return;

    const { data, error } = await supabase
        .from('games')
        .select('id, slug')
        .eq('is_active', true)
        .order('sort_order', { ascending: true });

    if (error) {
        console.error('[match] Не удалось загрузить справочник игр:', error);
        return;
    }

    state.gamesBySlug = new Map((data ?? []).map((game) => [game.slug, game.id]));
}

function readFilters() {
    const gameIds = [];
    for (const box of elements.gameCheckboxes) {
        if (box.checked) {
            const id = state.gamesBySlug.get(box.dataset.gameSlug ?? '');
            if (id) gameIds.push(id);
        }
    }

    const decencyRanges = [];
    for (const box of elements.decencyCheckboxes) {
        if (box.checked) {
            decencyRanges.push({
                min: Number(box.dataset.decencyMin ?? 0),
                max: Number(box.dataset.decencyMax ?? 0),
            });
        }
    }

    const languages = [];
    for (const box of elements.languageCheckboxes) {
        if (box.checked) {
            languages.push(box.value);
        }
    }

    return { gameIds, decencyRanges, languages };
}

async function loadLobbies() {
    if (!isSupabaseConfigured()) {
        toast('Supabase не настроен. Заполните js/config.js.', {
            type: 'error',
            duration: 5000,
        });
        renderLobbies([]);
        return;
    }

    try {
        const filters = readFilters();

        // Собираем id профилей, подходящих под фильтры порядочности и языка.
        let profileIds = null;
        const hasProfileFilter = filters.decencyRanges.length > 0
            || filters.languages.length > 0;

        if (hasProfileFilter) {
            let profileQuery = supabase.from('profiles').select('id');

            if (filters.decencyRanges.length > 0) {
                const decencyFilter = filters.decencyRanges
                    .map((r) => `decency_score.gte.${r.min}.and.decency_score.lte.${r.max}`)
                    .join(',');
                profileQuery = profileQuery.or(decencyFilter);
            }

            if (filters.languages.length > 0) {
                profileQuery = profileQuery.in('language', filters.languages);
            }

            const { data: profiles, error: profilesError } = await profileQuery;
            if (profilesError) throw profilesError;

            profileIds = new Set((profiles ?? []).map((p) => p.id));
            if (profileIds.size === 0) {
                renderLobbies([]);
                return;
            }
        }

        let lobbyQuery = supabase
            .from('lobbies')
            .select(
                'id, title, owner:profiles(username, display_name, avatar_url, language, decency_score), game:games(name, logo_url, slug), created_at',
            )
            .eq('status', 'open')
            .order('created_at', { ascending: false });

        if (filters.gameIds.length > 0) {
            lobbyQuery = lobbyQuery.in('game_id', filters.gameIds);
        }

        if (hasProfileFilter) {
            lobbyQuery = lobbyQuery.in('owner_id', [...profileIds]);
        }

        const { data: lobbies, error } = await lobbyQuery;
        if (error) throw error;

        renderLobbies(lobbies ?? []);
    } catch (error) {
        console.error('[match] Не удалось загрузить анкеты:', error);
        toast('Не удалось загрузить анкеты. Попробуйте ещё раз.', {
            type: 'error',
            duration: 5000,
        });
        renderLobbies([]);
    }
}

function renderLobbies(lobbies) {
    if (!elements.playersList || !elements.playersEmpty || !elements.template) return;

    elements.playersList.textContent = '';

    if (lobbies.length === 0) {
        elements.playersEmpty.hidden = false;
        elements.playersList.hidden = true;
        return;
    }

    elements.playersEmpty.hidden = true;
    elements.playersList.hidden = false;

    for (const lobby of lobbies) {
        const owner = (lobby && lobby.owner) || {};
        const node = elements.template.content.firstElementChild.cloneNode(true);

        const avatar = node.querySelector('.playerAvatar');
        setAvatar(avatar, owner.avatar_url);
        if (avatar) {
            avatar.alt = owner.username ? `Аватар ${owner.username}` : 'аватар';
        }

        const nick = node.querySelector('.playerNick');
        if (nick) {
            nick.textContent = owner.display_name || owner.username || 'Игрок';
        }

        const lang = node.querySelector('.playerLang');
        if (lang) {
            lang.textContent = LANGUAGE_LABELS[owner.language] || owner.language || '';
        }

        const decency = node.querySelector('.playerDecency');
        if (decency) {
            decency.textContent = formatDecency(owner.decency_score);
        }

        elements.playersList.append(node);
    }
}

function bindFilters() {
    const allCheckboxes = [
        ...elements.gameCheckboxes,
        ...elements.decencyCheckboxes,
        ...elements.languageCheckboxes,
    ];

    const reload = debounce(() => {
        loadLobbies();
    }, 300);

    for (const box of allCheckboxes) {
        box.addEventListener('change', reload);
    }
}

async function init() {
    await loadGames();
    loadLobbies();
    bindFilters();
}

init();
