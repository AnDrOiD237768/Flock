import '../bootstrap.js';
import { guardAuthenticatedPage } from '../lib/guards.js';
import { supabase, isSupabaseConfigured } from '../supabase.js';
import { toast, isSafeImageUrl } from '../lib/dom.js';
import { createKeyring } from '../lib/keyring.js';

const DEFAULT_AVATAR = '../img/playerAvatar.svg';
const MESSAGE_LIMIT = 4000;
const MOBILE_QUERY = '(max-width: 768px)';
const mobileMedia = window.matchMedia(MOBILE_QUERY);

// Сквозное шифрование: включено по умолчанию. Если WebCrypto/IndexedDB
// недоступны или ключ не найден, чат работает в легаси-режиме без E2E.
const E2E_ENABLED = true;

const elements = {
    mainContent: document.getElementById('mainContent'),
    chatHeader: document.getElementById('chatHeader'),
    chatBack: document.getElementById('chatBack'),
    chatBadge: document.getElementById('chatBadge'),
    chatBadgeText: document.getElementById('chatBadgeText'),
    keyNotice: document.getElementById('keyNotice'),
    keyNoticeText: document.getElementById('keyNoticeText'),
    keyReset: document.getElementById('keyReset'),
    chatMessages: document.getElementById('chatMessages'),
    messagesEmpty: document.getElementById('messagesEmpty'),
    chatForm: document.getElementById('chatForm'),
    messageInput: document.getElementById('messageInput'),
    sendButton: document.getElementById('sendButton'),

    replyBar: document.getElementById('replyBar'),
    replyBarAuthor: document.getElementById('replyBarAuthor'),
    replyBarText: document.getElementById('replyBarText'),
    replyCancel: document.getElementById('replyCancel'),

    friendsList: document.getElementById('friendsList'),
    dialogsEmpty: document.getElementById('dialogsEmpty'),

    dialogTemplate: document.getElementById('dialogTemplate'),
    messageTemplate: document.getElementById('messageTemplate'),
};

const state = {
    user: null,
    e2e: null,            // экземпляр keyring
    e2eReady: false,      // готово к шифрованию/расшифровке
    dialogs: [],
    activeId: null,
    activePeerId: null,   // id собеседника в активном диалоге
    channel: null,
    messagesById: new Map(),
    loadToken: 0,
    sending: false,
    messageStatus: new Map(), // messageId -> 'sent' | 'read'
    lastReadAt: new Map(),    // conversationId -> last_read_at (ISO)
    replyTarget: null,        // { id, author, text }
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

function formatPreview(body, encVersion) {
    if (encVersion === 1) return 'Зашифрованное сообщение';
    return String(body ?? '').replace(/\s+/g, ' ').trim();
}

function timeValue(value) {
    const parsed = Date.parse(value ?? '');
    return Number.isFinite(parsed) ? parsed : 0;
}

function formatTime(value) {
    const date = new Date(value ?? '');
    if (!Number.isFinite(date.getTime())) return '';
    return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

/* ------------------------------------------------------------------ */
/* Шифрование                                                         */
/* ------------------------------------------------------------------ */

function updateE2EUI() {
    const ready = state.e2eReady;
    const status = state.e2e?.status ?? 'off';

    if (elements.chatBadge) {
        if (ready) {
            elements.chatBadge.hidden = false;
            elements.chatBadge.className = 'chatBadge is-on';
            elements.chatBadgeText.textContent = 'Сквозное шифрование';
        } else if (status === 'locked') {
            elements.chatBadge.hidden = false;
            elements.chatBadge.className = 'chatBadge is-warn';
            elements.chatBadgeText.textContent = 'Ключ недоступен';
        } else {
            elements.chatBadge.hidden = true;
        }
    }

    if (elements.keyNotice) {
        if (!ready && status === 'locked') {
            elements.keyNotice.hidden = false;
            elements.keyNoticeText.textContent =
                'Приватный ключ не найден в этом браузере. Новые сообщения нельзя отправить, а старые не расшифровать.';
            if (elements.keyReset) {
                elements.keyReset.hidden = false;
            }
        } else {
            elements.keyNotice.hidden = true;
            if (elements.keyReset) {
                elements.keyReset.hidden = true;
            }
        }
    }
}

async function initE2E() {
    if (!E2E_ENABLED) {
        state.e2eReady = false;
        updateE2EUI();
        return;
    }

    try {
        state.e2e = await createKeyring(supabase, state.user.id);
        state.e2eReady = state.e2e.status === 'ready';
    } catch (error) {
        console.warn('[e2e] Ключring не инициализирован:', error);
        state.e2e = null;
        state.e2eReady = false;
    }

    updateE2EUI();

    if (state.e2eReady && elements.keyReset) {
        elements.keyReset.addEventListener('click', async () => {
            try {
                await state.e2e.reset();
                state.e2eReady = state.e2e?.status === 'ready';
                updateE2EUI();
                if (state.e2eReady) {
                    toast('Ключ сброшен. Новый ключ опубликован.', { duration: 3000 });
                }
            } catch (error) {
                console.error('[e2e] Не удалось сбросить ключ:', error);
                toast('Не удалось сбросить ключ.', { type: 'error', duration: 4000 });
            }
        });
    }
}

/* ------------------------------------------------------------------ */
/* Мобильное переключение экранов                                     */
/* ------------------------------------------------------------------ */

function setChatView(open) {
    if (!elements.mainContent) return;

    const changed = elements.mainContent.classList.toggle('is-chat-open', open);
    if (!changed) return;

    if (open) {
        requestAnimationFrame(scrollToBottom);
        return;
    }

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
            .select('id, conversation_id, sender_id, body, enc_version, created_at')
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
            peerId: otherMember?.profile_id ?? null,
            title: isLobby
                ? (conversation.lobby?.title || 'Лобби-чат')
                : displayName(otherProfile),
            avatarUrl: isLobby
                ? DEFAULT_AVATAR
                : (otherProfile?.avatar_url || DEFAULT_AVATAR),
            lastMessage: lastMessage
                ? formatPreview(lastMessage.body, lastMessage.enc_version)
                : '',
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

    dialog.lastMessage = formatPreview(message.body, message.enc_version);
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

function addMessageToState(message, peerId) {
    if (!message?.id || state.messagesById.has(message.id)) return false;

    state.messagesById.set(message.id, {
        id: message.id,
        conversation_id: message.conversation_id,
        sender_id: message.sender_id,
        body: String(message.body ?? ''),
        enc_version: Number(message.enc_version ?? 0),
        reply_to_id: message.reply_to_id ?? null,
        created_at: message.created_at ?? new Date().toISOString(),
        peerId,
    });
    return true;
}

async function resolveMessageText(message) {
    // Легаси-сообщения или E2E выключен — возвращаем текст как есть.
    if (!state.e2eReady || message.enc_version !== 1) {
        return message.body;
    }

    const peerId = message.peerId ?? state.activePeerId;
    if (!peerId) return '[зашифровано]';

    try {
        const decrypted = await state.e2e.decryptFor(
            message.conversation_id,
            peerId,
            message,
        );
        if (!decrypted) return '[не удалось расшифровать]';
        return decrypted;
    } catch {
        return '[не удалось расшифровать]';
    }
}

async function buildMessageNode(message) {
    const node = elements.messageTemplate.content.firstElementChild.cloneNode(true);
    const isOwn = message.sender_id === state.user?.id;

    node.classList.add(isOwn ? 'outgoing' : 'incoming');
    node.dataset.messageId = message.id;

    // Цитата (ответ на сообщение)
    const quoteEl = node.querySelector('.message__quote');
    const quoteAuthor = node.querySelector('.message__quoteAuthor');
    const quoteText = node.querySelector('.message__quoteText');
    const textEl = node.querySelector('.message__text');
    const metaEl = node.querySelector('.message__meta');
    const timeEl = node.querySelector('.message__time');
    const ticksEl = node.querySelector('.message__ticks');
    const replyBtn = node.querySelector('.message__reply');

    let displayText = await resolveMessageText(message);
    let isLocked = false;

    if (message.enc_version === 1 && !state.e2eReady) {
        displayText = '[зашифровано]';
    } else if (message.enc_version === 1 && !peerCanDecrypt(message)) {
        displayText = '[не удалось расшифровать]';
        isLocked = true;
    }

    if (isLocked) {
        textEl.classList.add('is-locked');
    }

    if (message.reply_to_id) {
        const quoted = state.messagesById.get(message.reply_to_id);
        if (quoted) {
            const quotedAuthor = quoted.sender_id === state.user?.id ? 'Вы' : 'Собеседник';
            quoteAuthor.textContent = quotedAuthor;
            quoteText.textContent = String(await resolveMessageText(quoted)).slice(0, 120);
            quoteEl.hidden = false;
        } else {
            quoteAuthor.textContent = 'Сообщение';
            quoteText.textContent = '[неизвестное сообщение]';
            quoteEl.hidden = false;
        }
    } else {
        quoteEl.hidden = true;
    }

    textEl.textContent = displayText;
    timeEl.textContent = formatTime(message.created_at);

    // Подтверждения только для своих сообщений
    if (isOwn) {
        ticksEl.hidden = false;
        const status = state.messageStatus.get(message.id) ?? 'sent';
        ticksEl.classList.toggle('is-read', status === 'read');
    } else {
        ticksEl.hidden = true;
    }

    replyBtn.addEventListener('click', () => {
        setReplyTarget(message);
    });

    return node;
}

function peerCanDecrypt(message) {
    // Если мы не можем расшифровать — keyring вернёт null при реальной
    // попытке, но здесь делаем быструю проверку без сети.
    return state.e2eReady && !!state.e2e;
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

async function renderFeed() {
    if (!elements.chatMessages || !elements.messageTemplate) return;

    for (const node of elements.chatMessages.querySelectorAll('.message')) {
        node.remove();
    }

    const messages = [...state.messagesById.values()].sort(compareMessages);
    for (const message of messages) {
        elements.chatMessages.append(await buildMessageNode(message));
    }

    updateMessagesEmpty();
    scrollToBottom();
}

async function appendMessageNode(message) {
    if (!elements.chatMessages || !elements.messageTemplate) return;

    elements.chatMessages.append(await buildMessageNode(message));
    updateMessagesEmpty();
    scrollToBottom();
}

/* ------------------------------------------------------------------ */
/* Подтверждения прочтения                                            */
/* ------------------------------------------------------------------ */

async function markRead(conversationId = state.activeId) {
    if (!conversationId || !state.user) return;

    try {
        const { data, error } = await supabase.rpc('mark_conversation_read', {
            p_conversation_id: conversationId,
        });

        if (error) throw error;

        const readAt = data ?? new Date().toISOString();
        state.lastReadAt.set(conversationId, readAt);
        updateReadTicks(conversationId, readAt);
    } catch (error) {
        console.warn('[chat] Не удалось обновить last_read_at:', error);
    }
}

function updateReadTicks(conversationId, readAt) {
    if (!readAt) return;

    const readTime = timeValue(readAt);
    for (const [messageId, message] of state.messagesById) {
        if (message.sender_id !== state.user?.id) continue;
        if (message.conversation_id !== conversationId) continue;
        if (timeValue(message.created_at) <= readTime) {
            state.messageStatus.set(messageId, 'read');
        }
    }

    // Перерисовываем только свои сообщения в активном диалоге
    if (conversationId === state.activeId) {
        for (const node of elements.chatMessages.querySelectorAll('.message.outgoing')) {
            const messageId = node.dataset.messageId;
            const message = state.messagesById.get(messageId);
            if (!message) continue;
            const ticksEl = node.querySelector('.message__ticks');
            if (ticksEl) {
                ticksEl.classList.toggle('is-read', state.messageStatus.get(messageId) === 'read');
            }
        }
    }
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
        console.warn('[chat] Не удалось отписаться от realtime-канала:', error);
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

                if (addMessageToState(message, state.activePeerId)) {
                    await appendMessageNode(message);
                }

                updateDialogPreview(conversationId, message);

                if (message.sender_id !== state.user?.id) {
                    markRead(conversationId);
                }
            },
        )
        .on(
            'postgres_changes',
            {
                event: 'UPDATE',
                schema: 'public',
                table: 'conversation_members',
                filter: `conversation_id=eq.${conversationId}`,
            },
            (payload) => {
                const record = payload?.new;
                if (!record || record.profile_id === state.user?.id) return;

                const readAt = record.last_read_at;
                if (!readAt) return;

                state.lastReadAt.set(conversationId, readAt);
                updateReadTicks(conversationId, readAt);
            },
        )
        .subscribe((status) => {
            if (status === 'CHANNEL_ERROR') {
                console.warn('[chat] Ошибка realtime-канала для диалога', conversationId);
            }
        });

    state.channel = channel;
}

/* ------------------------------------------------------------------ */
/* Ответ на сообщение                                                 */
/* ------------------------------------------------------------------ */

function setReplyTarget(message) {
    const author = message.sender_id === state.user?.id ? 'Вы' : 'Собеседник';
    const text = resolveMessageText(message);

    state.replyTarget = {
        id: message.id,
        author,
        text: String(text ?? '').slice(0, 200),
    };

    if (elements.replyBarAuthor) {
        elements.replyBarAuthor.textContent = state.replyTarget.author;
    }
    if (elements.replyBarText) {
        elements.replyBarText.textContent = state.replyTarget.text;
    }
    if (elements.replyBar) {
        elements.replyBar.hidden = false;
    }

    if (elements.messageInput) {
        elements.messageInput.focus();
    }
}

function clearReplyTarget() {
    state.replyTarget = null;
    if (elements.replyBar) {
        elements.replyBar.hidden = true;
    }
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

    setChatView(true);

    const token = ++state.loadToken;

    await stopRealtime();

    if (token !== state.loadToken) return;

    state.activeId = conversationId;
    state.activePeerId = dialog.peerId ?? null;
    state.messagesById = new Map();
    state.messageStatus.clear();
    state.lastReadAt.delete(conversationId);
    clearReplyTarget();
    await renderFeed();
    highlightDialog(conversationId);
    updateUrl(conversationId);
    setComposerEnabled(true);

    if (elements.chatHeader) {
        elements.chatHeader.textContent = dialog.title;
    }

    startRealtime(conversationId);

    // Проверим доступность ключа собеседника заранее, чтобы не ломать отправку.
    if (state.e2eReady && state.activePeerId) {
        const peerKey = await state.e2e.getPeerKey(state.activePeerId);
        if (!peerKey) {
            toast(
                'Собеседник ещё не открыл чат после включения шифрования. ' +
                'Попросите его открыть любой диалог — ключи обменяются автоматически.',
                { type: 'warn', duration: 6000 },
            );
        }
    }

    try {
        const { data, error } = await supabase
            .from('messages')
            .select('id, conversation_id, sender_id, body, enc_version, reply_to_id, created_at')
            .eq('conversation_id', conversationId)
            .order('created_at', { ascending: false })
            .limit(200);

        if (error) throw error;
        if (token !== state.loadToken || state.activeId !== conversationId) return;

        for (const message of data ?? []) {
            addMessageToState(message, state.activePeerId);
        }

        await renderFeed();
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

    // При включённом E2E и неготовом ключе — отправка невозможна.
    if (state.e2eReady === false && E2E_ENABLED && state.e2e?.status === 'locked') {
        toast('Невозможно отправить: приватный ключ недоступен.', { type: 'error', duration: 4000 });
        return;
    }

    state.sending = true;
    if (elements.sendButton) elements.sendButton.disabled = true;

    const messageId = crypto.randomUUID?.() ?? String(Date.now());
    const now = new Date().toISOString();

    try {
        let insertBody = body;
        let encVersion = 0;

        if (state.e2eReady && state.activePeerId) {
            const encrypted = await state.e2e.encryptFor(
                state.activeId,
                state.activePeerId,
                {
                    conversationId: state.activeId,
                    senderId: state.user.id,
                    messageId,
                    text: body,
                },
            );

            if (encrypted) {
                insertBody = encrypted;
                encVersion = 1;
            } else {
                throw new Error(
                    'Не удалось зашифровать сообщение: ключ собеседника недоступен. ' +
                    'Попросите собеседника открыть любой диалог, чтобы обменяться ключами.',
                );
            }
        }

        const { data, error } = await supabase
            .from('messages')
            .insert({
                id: messageId,
                conversation_id: state.activeId,
                sender_id: state.user.id,
                body: insertBody,
                enc_version: encVersion,
                reply_to_id: state.replyTarget?.id ?? null,
            })
            .select('id, conversation_id, sender_id, body, enc_version, reply_to_id, created_at')
            .single();

        if (error) throw error;

        if (elements.messageInput) {
            elements.messageInput.value = '';
        }

        clearReplyTarget();

        const inserted = {
            id: data.id,
            conversation_id: data.conversation_id,
            sender_id: data.sender_id,
            body: data.body,
            enc_version: data.enc_version,
            reply_to_id: data.reply_to_id ?? null,
            created_at: data.created_at ?? now,
            peerId: state.activePeerId,
        };

        state.messageStatus.set(data.id, 'sent');

        if (addMessageToState(inserted, state.activePeerId)) {
            await appendMessageNode(inserted);
        }

        updateDialogPreview(data.conversation_id, inserted);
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

    elements.replyCancel?.addEventListener('click', () => {
        clearReplyTarget();
        if (elements.messageInput) {
            elements.messageInput.focus();
        }
    });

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

    await initE2E();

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
