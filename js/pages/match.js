import '../bootstrap.js';
import { supabase, isSupabaseConfigured } from '../supabase.js';
import { getSession } from '../auth.js';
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
    createLobbyBtn: document.getElementById('createLobbyBtn'),
    createLobbyDialog: document.getElementById('createLobbyDialog'),
    createLobbyForm: document.getElementById('createLobbyForm'),
    createLobbySubmit: document.getElementById('createLobbySubmit'),
    createLobbyMessage: document.getElementById('createLobbyMessage'),
    lobbyGame: document.getElementById('lobbyGame'),
    lobbyTitle: document.getElementById('lobbyTitle'),
    lobbyDescription: document.getElementById('lobbyDescription'),
    lobbyLanguage: document.getElementById('lobbyLanguage'),
    lobbySlots: document.getElementById('lobbySlots'),
    gameCheckboxes: document.querySelectorAll('#filters [data-filter="game"]'),
    decencyCheckboxes: document.querySelectorAll('#filters [data-filter="decency"]'),
    languageCheckboxes: document.querySelectorAll('#filters [data-filter="language"]'),
};

const state = {
    games: [],
    gamesBySlug: new Map(),
    user: null,
    userLanguage: 'ru',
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
        .select('id, slug, name')
        .eq('is_active', true)
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true });

    if (error) {
        console.error('[match] Не удалось загрузить справочник игр:', error);
        return;
    }

    state.games = data ?? [];
    state.gamesBySlug = new Map(state.games.map((game) => [game.slug, game.id]));
    renderGameSelect();
}

function renderGameSelect() {
    const select = elements.lobbyGame;
    if (!select) return;

    select.innerHTML = '<option value="">Выберите игру</option>';
    for (const game of state.games) {
        const option = document.createElement('option');
        option.value = game.id;
        option.textContent = game.name;
        select.append(option);
    }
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
                    .map((r) => `and(decency_score.gte.${r.min},decency_score.lte.${r.max})`)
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
                'id, owner_id, title, owner:profiles!lobbies_owner_id_fkey(username, display_name, avatar_url, language, decency_score), game:games(name, logo_url, slug), created_at',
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
        const isOwn = state.user && lobby.owner_id === state.user.id;
        const node = elements.template.content.firstElementChild.cloneNode(true);

        node.dataset.lobbyId = lobby.id;
        node.dataset.ownerId = lobby.owner_id;

        const closeBtn = node.querySelector('.closeLobbyBtn');
        const chatBtn = node.querySelector('.openChatBtn');

        if (isOwn) {
            closeBtn.hidden = false;
            chatBtn.hidden = true;
        } else {
            closeBtn.hidden = true;
            chatBtn.hidden = false;
        }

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

function clearCreateMessage() {
    if (!elements.createLobbyMessage) return;
    elements.createLobbyMessage.textContent = '';
    elements.createLobbyMessage.hidden = true;
}

function showCreateMessage(text) {
    if (!elements.createLobbyMessage) return;
    elements.createLobbyMessage.textContent = text;
    elements.createLobbyMessage.hidden = false;
}

function setCreateButtonBusy(busy) {
    if (!elements.createLobbySubmit) return;
    elements.createLobbySubmit.disabled = busy;
    elements.createLobbySubmit.textContent = busy ? 'Публикуем…' : 'Опубликовать';
}

function openCreateDialog() {
    if (!elements.createLobbyDialog) return;
    elements.createLobbyForm.reset();
    elements.lobbySlots.value = 5;
    if (state.userLanguage) {
        elements.lobbyLanguage.value = state.userLanguage;
    }
    clearCreateMessage();
    elements.createLobbyDialog.showModal();
}

async function handleCreateSubmit(event) {
    event.preventDefault();
    if (!state.user) return;

    const gameId = elements.lobbyGame.value;
    if (!gameId) {
        showCreateMessage('Выберите игру.');
        return;
    }

    setCreateButtonBusy(true);
    clearCreateMessage();

    try {
        const { error } = await supabase
            .from('lobbies')
            .insert({
                owner_id: state.user.id,
                game_id: gameId,
                title: elements.lobbyTitle.value.trim(),
                description: elements.lobbyDescription.value.trim() || null,
                language: elements.lobbyLanguage.value,
                slots_total: Number(elements.lobbySlots.value) || 5,
                status: 'open',
            });

        if (error) throw error;

        elements.createLobbyDialog.close();
        toast('Анкета опубликована.', { type: 'info', duration: 3000 });
        loadLobbies();
    } catch (error) {
        console.error('[match] Не удалось создать анкету:', error);
        showCreateMessage('Не удалось создать анкету. Попробуйте ещё раз.');
    } finally {
        setCreateButtonBusy(false);
    }
}

async function loadUserProfile() {
    if (!state.user) return;

    const { data, error } = await supabase
        .from('profiles')
        .select('language')
        .eq('id', state.user.id)
        .maybeSingle();

    if (error) {
        console.error('[match] Не удалось загрузить язык профиля:', error);
        return;
    }

    if (data?.language) {
        state.userLanguage = data.language;
    }
}

/* Находит существующий личный диалог с пользователем или создаёт новый. */
async function getOrCreateDirectConversation(otherUserId) {
    const { data: memberships, error: mError } = await supabase
        .from('conversation_members')
        .select('conversation_id')
        .eq('profile_id', state.user.id);

    if (mError) throw mError;

    const conversationIds = (memberships ?? []).map((m) => m.conversation_id);

    for (const convId of conversationIds) {
        const { data: conv, error: cError } = await supabase
            .from('conversations')
            .select('id, kind')
            .eq('id', convId)
            .eq('kind', 'direct')
            .single();

        if (cError || !conv) continue;

        const { data: members, error: memError } = await supabase
            .from('conversation_members')
            .select('profile_id')
            .eq('conversation_id', convId);

        if (memError) throw memError;

        if ((members ?? []).some((m) => m.profile_id === otherUserId)) {
            return convId;
        }
    }

    const { data: created, error: createError } = await supabase
        .from('conversations')
        .insert({ kind: 'direct', created_by: state.user.id })
        .select('id')
        .single();

    if (createError) throw createError;

    const { error: membersError } = await supabase
        .from('conversation_members')
        .insert([
            { conversation_id: created.id, profile_id: state.user.id },
            { conversation_id: created.id, profile_id: otherUserId },
        ]);

    if (membersError) throw membersError;

    return created.id;
}

function bindCardActions() {
    elements.playersList.addEventListener('click', async (event) => {
        const chatBtn = event.target.closest('.openChatBtn');
        if (chatBtn) {
            event.preventDefault();

            const card = chatBtn.closest('.playerCard');
            const ownerId = card?.dataset.ownerId;
            if (!ownerId) return;

            if (!state.user) {
                window.location.replace('loginPage.html?mode=login&next=matchPage.html');
                return;
            }

            try {
                const conversationId = await getOrCreateDirectConversation(ownerId);
                window.location.href = `flockChat.html?conversation=${conversationId}`;
            } catch (error) {
                console.error('[match] Не удалось открыть чат:', error);
                toast('Не удалось открыть чат. Попробуйте ещё раз.', {
                    type: 'error',
                    duration: 5000,
                });
            }
            return;
        }

        const closeBtn = event.target.closest('.closeLobbyBtn');
        if (closeBtn) {
            const card = closeBtn.closest('.playerCard');
            const lobbyId = card?.dataset.lobbyId;
            if (!lobbyId || !state.user) return;

            if (!window.confirm('Закрыть анкету?')) return;

            try {
                const { error } = await supabase
                    .from('lobbies')
                    .update({ status: 'closed' })
                    .eq('id', lobbyId)
                    .eq('owner_id', state.user.id);

                if (error) throw error;

                toast('Анкета закрыта.', { type: 'info', duration: 3000 });
                loadLobbies();
            } catch (error) {
                console.error('[match] Не удалось закрыть анкету:', error);
                toast('Не удалось закрыть анкету. Попробуйте ещё раз.', {
                    type: 'error',
                    duration: 5000,
                });
            }
        }
    });
}

function bindCreateLobby() {
    if (!elements.createLobbyBtn || !elements.createLobbyDialog) return;

    elements.createLobbyBtn.addEventListener('click', openCreateDialog);

    elements.createLobbyDialog.addEventListener('click', (event) => {
        if (event.target === elements.createLobbyDialog) {
            elements.createLobbyDialog.close();
        }
    });

    elements.createLobbyForm.addEventListener('submit', handleCreateSubmit);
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

    const session = await getSession();
    state.user = session?.user ?? null;

    if (state.user) {
        elements.createLobbyBtn.hidden = false;
        await loadUserProfile();
    }

    loadLobbies();
    bindFilters();
    bindCreateLobby();
    bindCardActions();
}

init();
