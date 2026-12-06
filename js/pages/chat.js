import '../bootstrap.js';
import { guardAuthenticatedPage } from '../lib/guards.js';
import { supabase, isSupabaseConfigured } from '../supabase.js';
import { toast, isSafeImageUrl } from '../lib/dom.js';

const DEFAULT_AVATAR = '../img/playerAvatar.svg';
const MESSAGE_LIMIT = 4000;
const MOBILE_QUERY = '(max-width: 768px)';
const mobileMedia = window.matchMedia(MOBILE_QUERY);

const elements = {
    mainContent: document.getElementById('mainContent'),
    chatHeader: document.getElementById('chatHeader'),
    chatBack: document.getElementById('chatBack'),
    chatMessages: document.getElementById('chatMessages'),
    messagesEmpty: document.getElementById('messagesEmpty'),
    chatForm: document.getElementById('chatForm'),
    messageInput: document.getElementById('messageInput'),
    sendButton: document.getElementById('sendButton'),

    friendsList: document.getElementById('friendsList'),
    dialogsEmpty: document.getElementById('dialogsEmpty'),

    dialogTemplate: document.getElementById('dialogTemplate'),
    messageTemplate: document.getElementById('messageTemplate'),
};

const state = {
    user: null,
    dialogs: [],
    activeId: null,
    channel: null,
    messagesById: new Map(),
    loadToken: 0,
    sending: false,
};

/* ------------------------------------------------------------------ */
/* Вспомогательные функции                                            */
/* ------------------------------------------------------------------ */

function displayName(profile) {
    if (!profile) return 'Диалог';

    return String(profile.display_name ?? '').trim()
        || String(profile.username ?? '').trim()
        || 'Игрок';
}

function setAvatar(img, url) {
    if (!img) return;

    const source = isSafeImageUrl(url) ? String(url).trim() : DEFAULT_AVATAR;
    img.onerror = () => {
        img.onerror = null;
        img.src = DEFAULT_AVATAR;
    };
    img.src = source;
}

function formatPreview(body) {
    return String(body ?? '').replace(/\s+/g, ' ').trim();
}

function timeValue(value) {
    const parsed = Date.parse(value ?? '');
    return Number.isFinite(parsed) ? parsed : 0;
}

/* ------------------------------------------------------------------ */
/* Мобильное переключение экранов                                     */
/* ------------------------------------------------------------------ */

function setChatView(open) {
    if (!elements.mainContent) return;

    const changed = elements.mainContent.classList.toggle('is-chat-open', open);
    if (!changed) return;

    if (open) {
        // Панель чата могла быть скрыта через display: none — прокручиваем
        // ленту после того, как она стала видимой.
        requestAnimationFrame(scrollToBottom);
        return;
    }

    // «Назад» на мобильных: убираем фокус, чтобы не висела экранная клавиатура.
    if (elements.messageInput && document.activeElement === elements.messageInput) {
        elements.messageInput.blur();
    }
}

function syncViewportHeight() {
    const root = document.documentElement;
    const viewport = window.visualViewport;

    if (!mobileMedia.matches || !viewport || viewport.scale > 1.01) {
        root.style.removeProperty('--chat-vh');
        return;
    }

    root.style.setProperty('--chat-vh', `${Math.round(viewport.height)}px`);
}

function bindViewportHeight() {
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', syncViewportHeight);
        window.visualViewport.addEventListener('scroll', syncViewportHeight);
    }

    if (typeof mobileMedia.addEventListener === 'function') {
        mobileMedia.addEventListener('change', syncViewportHeight);
    } else if (typeof mobileMedia.addListener === 'function') {
        mobileMedia.addListener(syncViewportHeight);
    }

    syncViewportHeight();
}

/* ------------------------------------------------------------------ */
/* Список диалогов                                                    */
/* ------------------------------------------------------------------ */

function sortDialogs() {
    state.dialogs.sort((a, b) => timeValue(b.lastMessageAt) - timeValue(a.lastMessageAt));
}

async function loadDialogs() {
    const userId = state.user.id;

    const { data: memberships, error } = await supabase
        .from('conversation_members')
        .select(`
            conversation_id,
            joined_at,
            conversation:conversations!conversation_members_conversation_id_fkey(
                id, kind, created_at,
                lobby:lobbies!conversations_lobby_id_fkey(title)
            )
        `)
        .eq('profile_id', userId);

    if (error) throw error;

    const rows = (memberships ?? []).filter((row) => row.conversation);
    const conversationIds = rows.map((row) => row.conversation_id);

    if (conversationIds.length === 0) {
        state.dialogs = [];
        renderDialogs();
        return;
    }

    const [membersResult, lastMessagesResult] = await Promise.all([
        supabase
            .from('conversation_members')
            .select(`
                conversation_id, profile_id,
                profile:profiles!conversation_members_profile_id_fkey(
                    id, username, display_name, avatar_url
                )
            `)
            .in('conversation_id', conversationIds),
        supabase
            .from('messages')
            .select('id, conversation_id, sender_id, body, created_at')
            .in('conversation_id', conversationIds)
            .order('created_at', { ascending: false })
            .limit(500),
    ]);

    if (membersResult.error) throw membersResult.error;
    if (lastMessagesResult.error) throw lastMessagesResult.error;

    const membersByConversation = new Map();
    for (const member of membersResult.data ?? []) {
        const list = membersByConversation.get(member.conversation_id) ?? [];
        list.push(member);
        membersByConversation.set(member.conversation_id, list);
    }

    const lastMessageByConversation = new Map();
    for (const message of lastMessagesResult.data ?? []) {
        if (!lastMessageByConversation.has(message.conversation_id)) {
            lastMessageByConversation.set(message.conversation_id, message);
        }
    }

    state.dialogs = rows.map((row) => {
        const conversation = row.conversation;
        const members = membersByConversation.get(row.conversation_id) ?? [];
        const otherMember = members.find((member) => member.profile_id !== userId) ?? null;
        const otherProfile = otherMember?.profile ?? null;
        const lastMessage = lastMessageByConversation.get(row.conversation_id) ?? null;
        const isLobby = conversation.kind === 'lobby';

        return {
            id: row.conversation_id,
            kind: conversation.kind,
            title: isLobby
                ? (conversation.lobby?.title || 'Лобби-чат')
                : displayName(otherProfile),
            avatarUrl: isLobby
                ? DEFAULT_AVATAR
                : (otherProfile?.avatar_url || DEFAULT_AVATAR),
            lastMessage: lastMessage ? formatPreview(lastMessage.body) : '',
            lastMessageAt: lastMessage?.created_at ?? conversation.created_at ?? row.joined_at ?? null,
        };
    });

    sortDialogs();
    renderDialogs();
}

function renderDialogs() {
    if (!elements.friendsList || !elements.dialogTemplate) return;

    for (const node of elements.friendsList.querySelectorAll('.friendBlock')) {
        node.remove();
    }

    if (elements.dialogsEmpty) {
        elements.dialogsEmpty.hidden = state.dialogs.length > 0;
    }

    for (const dialog of state.dialogs) {
        const node = elements.dialogTemplate.content.firstElementChild.cloneNode(true);
        node.dataset.conversationId = dialog.id;
        node.classList.toggle('active', dialog.id === state.activeId);

        const avatar = node.querySelector('.playerAvatar');
        setAvatar(avatar, dialog.avatarUrl);
        if (avatar) {
            avatar.alt = `Аватар ${dialog.title}`;
        }

        node.querySelector('.friendNickname').textContent = dialog.title;
        node.querySelector('.lastMessage').textContent = dialog.lastMessage || 'Пока нет сообщений';

        elements.friendsList.append(node);
    }
}

function highlightDialog(conversationId) {
    if (!elements.friendsList) return;

    for (const node of elements.friendsList.querySelectorAll('.friendBlock')) {
        node.classList.toggle('active', node.dataset.conversationId === conversationId);
    }
}

function updateDialogPreview(conversationId, message) {
    const dialog = state.dialogs.find((item) => item.id === conversationId);
    if (!dialog) return;

    dialog.lastMessage = formatPreview(message.body);
    dialog.lastMessageAt = message.created_at ?? new Date().toISOString();
    sortDialogs();
    renderDialogs();
}

/* ------------------------------------------------------------------ */
/* Лента сообщений                                                    */
/* ------------------------------------------------------------------ */

function compareMessages(a, b) {
    return timeValue(a.created_at) - timeValue(b.created_at)
        || String(a.id).localeCompare(String(b.id));
}

function addMessageToState(message) {
    if (!message?.id || state.messagesById.has(message.id)) return false;

    state.messagesById.set(message.id, {
        id: message.id,
        conversation_id: message.conversation_id,
        sender_id: message.sender_id,
        body: String(message.body ?? ''),
        created_at: message.created_at ?? new Date().toISOString(),
    });
    return true;
}

function buildMessageNode(message) {
    const node = elements.messageTemplate.content.firstElementChild.cloneNode(true);
    const isOwn = message.sender_id === state.user?.id;

    node.classList.add(isOwn ? 'outgoing' : 'incoming');
    node.dataset.messageId = message.id;
    node.textContent = message.body;

    return node;
}

function updateMessagesEmpty() {
    if (!elements.messagesEmpty) return;

    const hasMessages = state.messagesById.size > 0;
    elements.messagesEmpty.hidden = hasMessages;

    if (!hasMessages) {
        elements.messagesEmpty.textContent = state.activeId
            ? 'Напишите первое сообщение'
            : 'Выберите диалог из списка';
    }
}

function scrollToBottom() {
    if (!elements.chatMessages) return;
    elements.chatMessages.scrollTop = elements.chatMessages.scrollHeight;
}

function renderFeed() {
    if (!elements.chatMessages || !elements.messageTemplate) return;

    for (const node of elements.chatMessages.querySelectorAll('.message')) {
        node.remove();
    }

    const messages = [...state.messagesById.values()].sort(compareMessages);
    for (const message of messages) {
        elements.chatMessages.append(buildMessageNode(message));
    }

    updateMessagesEmpty();
    scrollToBottom();
}

function appendMessageNode(message) {
    if (!elements.chatMessages || !elements.messageTemplate) return;

    elements.chatMessages.append(buildMessageNode(message));
    updateMessagesEmpty();
    scrollToBottom();
}

/* ------------------------------------------------------------------ */
/* Realtime                                                           */
/* ------------------------------------------------------------------ */

async function stopRealtime() {
    if (!state.channel) return;

    const channel = state.channel;
    state.channel = null;

    try {
        await supabase.removeChannel(channel);
    } catch (error) {
        console.warn('[chat] Не удалось отписаться от канала realtime:', error);
    }
}

function startRealtime(conversationId) {
    const channel = supabase
        .channel(`messages-${conversationId}-${Date.now()}`)
        .on(
            'postgres_changes',
            {
                event: 'INSERT',
                schema: 'public',
                table: 'messages',
                filter: `conversation_id=eq.${conversationId}`,
            },
            (payload) => {
                if (state.activeId !== conversationId) return;

                const message = payload?.new;
                if (!message?.id) return;

                if (addMessageToState(message)) {
                    appendMessageNode(message);
                }

                updateDialogPreview(conversationId, message);

                if (message.sender_id !== state.user?.id) {
                    markRead(conversationId);
                }
            },
        )
        .subscribe((status) => {
            if (status === 'CHANNEL_ERROR') {
                console.warn('[chat] Ошибка realtime-канала для диалога', conversationId);
            }
        });

    state.channel = channel;
}

function markRead(conversationId = state.activeId) {
    if (!conversationId || !state.user) return;

    supabase
        .from('conversation_members')
        .update({ last_read_at: new Date().toISOString() })
        .eq('conversation_id', conversationId)
        .eq('profile_id', state.user.id)
        .then(({ error }) => {
            if (error) {
                console.warn('[chat] Не удалось обновить last_read_at:', error);
            }
        });
}

/* ------------------------------------------------------------------ */
/* Выбор диалога                                                      */
/* ------------------------------------------------------------------ */

function updateUrl(conversationId) {
    try {
        const url = new URL(window.location.href);
        url.searchParams.set('conversation', conversationId);
        window.history.replaceState({}, '', url);
    } catch (error) {
        console.warn('[chat] Не удалось обновить адрес страницы:', error);
    }
}

function setComposerEnabled(enabled) {
    if (elements.messageInput) {
        elements.messageInput.disabled = !enabled;
        elements.messageInput.placeholder = enabled ? 'Введите сообщение...' : 'Выберите диалог...';
    }

    if (elements.sendButton) {
        elements.sendButton.disabled = !enabled;
    }
}

async function selectConversation(conversationId) {
    const dialog = state.dialogs.find((item) => item.id === conversationId);
    if (!dialog) return;

    // На мобильных сразу переключаемся на экран чата, не дожидаясь сети.
    setChatView(true);

    const token = ++state.loadToken;

    await stopRealtime();

    // Пока отписывались от старого канала, пользователь мог выбрать другой диалог.
    if (token !== state.loadToken) return;

    state.activeId = conversationId;
    state.messagesById = new Map();
    renderFeed();
    highlightDialog(conversationId);
    updateUrl(conversationId);
    setComposerEnabled(true);

    if (elements.chatHeader) {
        elements.chatHeader.textContent = dialog.title;
    }

    startRealtime(conversationId);

    try {
        // Берём последние 200 сообщений (свежие первыми), а renderFeed()
        // сортирует их по возрастанию времени для хронологической ленты.
        const { data, error } = await supabase
            .from('messages')
            .select('id, conversation_id, sender_id, body, created_at')
            .eq('conversation_id', conversationId)
            .order('created_at', { ascending: false })
            .limit(200);

        if (error) throw error;
        if (token !== state.loadToken || state.activeId !== conversationId) return;

        for (const message of data ?? []) {
            addMessageToState(message);
        }

        renderFeed();
        markRead(conversationId);
    } catch (error) {
        if (token !== state.loadToken) return;

        console.error('[chat] Не удалось загрузить сообщения:', error);
        toast('Не удалось загрузить сообщения. Обновите страницу.', {
            type: 'error',
            duration: 5000,
        });
    }
}

/* ------------------------------------------------------------------ */
/* Отправка сообщения                                                 */
/* ------------------------------------------------------------------ */

async function handleSend(event) {
    event.preventDefault();

    if (!state.activeId || !state.user || state.sending) return;

    const body = String(elements.messageInput?.value ?? '').trim().slice(0, MESSAGE_LIMIT);
    if (!body) return;

    state.sending = true;
    if (elements.sendButton) elements.sendButton.disabled = true;

    try {
        const { data, error } = await supabase
            .from('messages')
            .insert({
                conversation_id: state.activeId,
                sender_id: state.user.id,
                body,
            })
            .select('id, conversation_id, sender_id, body, created_at')
            .single();

        if (error) throw error;

        if (elements.messageInput) {
            elements.messageInput.value = '';
        }

        if (data && data.conversation_id === state.activeId) {
            if (addMessageToState(data)) {
                appendMessageNode(data);
            }
            updateDialogPreview(data.conversation_id, data);
        }

        scrollToBottom();
    } catch (error) {
        console.error('[chat] Не удалось отправить сообщение:', error);
        toast('Не удалось отправить сообщение. Попробуйте ещё раз.', {
            type: 'error',
            duration: 5000,
        });
    } finally {
        state.sending = false;
        setComposerEnabled(Boolean(state.activeId));
        elements.messageInput?.focus();
    }
}

/* ------------------------------------------------------------------ */
/* Инициализация                                                      */
/* ------------------------------------------------------------------ */

function bindEvents() {
    elements.friendsList?.addEventListener('click', (event) => {
        const block = event.target.closest('.friendBlock');
        if (!block) return;

        const conversationId = block.dataset.conversationId;
        if (!conversationId) return;

        // Повторный выбор активного диалога на мобильных возвращает из списка
        // в уже открытый чат, не перезагружая его.
        if (conversationId === state.activeId) {
            setChatView(true);
            return;
        }

        selectConversation(conversationId);
    });

    elements.chatBack?.addEventListener('click', () => {
        setChatView(false);
    });

    elements.chatForm?.addEventListener('submit', handleSend);

    window.addEventListener('pagehide', () => {
        stopRealtime();
    });
}

async function initChat(session) {
    if (!isSupabaseConfigured()) {
        toast('Supabase не настроен. Заполните js/config.js.', {
            type: 'error',
            duration: 5000,
        });
        return;
    }

    state.user = session.user;
    bindEvents();
    bindViewportHeight();
    setComposerEnabled(false);

    try {
        await loadDialogs();
    } catch (error) {
        console.error('[chat] Не удалось загрузить диалоги:', error);
        toast('Не удалось загрузить диалоги. Обновите страницу.', {
            type: 'error',
            duration: 5000,
        });

        if (elements.dialogsEmpty) {
            elements.dialogsEmpty.textContent = 'Не удалось загрузить диалоги';
            elements.dialogsEmpty.hidden = false;
        }
    }

    const requestedId = new URLSearchParams(window.location.search).get('conversation');
    const requestedDialog = state.dialogs.find((dialog) => dialog.id === requestedId) ?? null;
    // На мобильных стартовый экран — список диалогов; чат открывается только
    // по явному выбору или по ссылке ?conversation=...
    const fallbackDialog = mobileMedia.matches ? null : (state.dialogs[0] ?? null);
    const target = requestedDialog ?? fallbackDialog;

    if (target) {
        await selectConversation(target.id);
        return;
    }

    state.activeId = null;
    setChatView(false);
    setComposerEnabled(false);
    updateMessagesEmpty();

    if (elements.chatHeader) {
        elements.chatHeader.textContent = 'Flock Chat';
    }
}

// Без активной сессии guard перенаправит на loginPage.html?next=flockChat.html.
const session = await guardAuthenticatedPage();

if (session) {
    try {
        await initChat(session);
    } catch (error) {
        console.error('[chat] Не удалось инициализировать чат:', error);
        toast('Не удалось открыть чат. Обновите страницу.', {
            type: 'error',
            duration: 5000,
        });
    }
}
