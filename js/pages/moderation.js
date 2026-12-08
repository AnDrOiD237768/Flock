import '../bootstrap.js';
import { guardAuthenticatedPage } from '../lib/guards.js';
import { supabase, isSupabaseConfigured } from '../supabase.js';
import { toast } from '../lib/dom.js';

const STATUS_LABELS = {
    pending: 'Ожидает',
    reviewing: 'В работе',
    upheld: 'Подтверждена',
    rejected: 'Отклонена',
    duplicate: 'Дубликат',
};

const REASON_LABELS = {
    insult: 'Оскорбления и токсичность',
    cheating: 'Читы или нечестная игра',
    scam: 'Мошенничество',
    spam: 'Спам и реклама',
    inappropriate: 'Неприемлемый контент',
    other: 'Другое',
};

const elements = {
    loading: document.getElementById('moderationLoading'),
    denied: document.getElementById('moderationDenied'),
    app: document.getElementById('moderationApp'),
    empty: document.getElementById('moderationEmpty'),
    list: document.getElementById('reportList'),
    statusFilter: document.getElementById('statusFilter'),
    refreshButton: document.getElementById('refreshButton'),
    cardTemplate: document.getElementById('reportCardTemplate'),

    dialog: document.getElementById('reportDialog'),
    dialogStatusHint: document.getElementById('dialogStatusHint'),
    detailTarget: document.getElementById('detailTarget'),
    detailDecency: document.getElementById('detailDecency'),
    detailReporter: document.getElementById('detailReporter'),
    detailCreated: document.getElementById('detailCreated'),
    detailReason: document.getElementById('detailReason'),
    detailDetails: document.getElementById('detailDetails'),
    decisionSeverity: document.getElementById('decisionSeverity'),
    decisionNote: document.getElementById('decisionNote'),
    decisionMessage: document.getElementById('decisionMessage'),
    resolutionButtons: document.querySelectorAll('[data-resolution]'),
};

const state = {
    user: null,
    reports: new Map(),
    activeId: null,
    busy: false,
};

function formatDecency(value) {
    const score = Number(value);
    if (!Number.isFinite(score)) return '0';
    return String(Math.trunc(score)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function profileName(profile) {
    return String(profile?.display_name ?? '').trim()
        || String(profile?.username ?? '').trim()
        || 'Игрок';
}

function profileHref(profileId) {
    return `playerPage.html?id=${encodeURIComponent(profileId)}`;
}

function formatDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';

    return date.toLocaleString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
}

function showMessage(text) {
    if (!elements.decisionMessage) return;
    elements.decisionMessage.textContent = text;
    elements.decisionMessage.hidden = false;
}

function clearMessage() {
    if (!elements.decisionMessage) return;
    elements.decisionMessage.textContent = '';
    elements.decisionMessage.hidden = true;
}

function showDenied() {
    elements.loading.hidden = true;
    elements.denied.hidden = false;
    elements.app.hidden = true;
}

function showApp() {
    elements.loading.hidden = true;
    elements.denied.hidden = true;
    elements.app.hidden = false;
}

/* ------------------------------------------------------------------ */
/* Очередь                                                            */
/* ------------------------------------------------------------------ */

async function loadReports() {
    const status = elements.statusFilter?.value || 'pending';

    let query = supabase
        .from('player_reports')
        .select(`
            id, reason, details, status, severity, resolution_note,
            created_at, resolved_at, reporter_id, target_id,
            reporter:profiles!player_reports_reporter_id_fkey(
                id, username, display_name, avatar_url
            ),
            target:profiles!player_reports_target_id_fkey(
                id, username, display_name, avatar_url, decency_score
            )
        `)
        .order('created_at', { ascending: true })
        .limit(100);

    if (status !== 'all') {
        query = query.eq('status', status);
    }

    const { data, error } = await query;
    if (error) throw error;

    renderReports(data ?? []);
}

function renderReports(rows) {
    if (!elements.list || !elements.cardTemplate) return;

    state.reports.clear();
    elements.list.textContent = '';

    const visible = rows.filter((row) => row && row.target);
    elements.empty.hidden = visible.length > 0;
    elements.list.hidden = visible.length === 0;

    for (const report of visible) {
        state.reports.set(report.id, report);

        const target = report.target ?? {};
        const reporter = report.reporter ?? null;
        const node = elements.cardTemplate.content.firstElementChild.cloneNode(true);

        node.dataset.reportId = report.id;

        const status = node.querySelector('.reportStatus');
        if (status) {
            status.dataset.status = report.status;
            status.textContent = STATUS_LABELS[report.status] || report.status;
        }

        const reason = node.querySelector('.reportReason');
        if (reason) {
            reason.textContent = REASON_LABELS[report.reason] || 'Другое';
        }

        const date = node.querySelector('.reportDate');
        if (date) {
            date.textContent = formatDateTime(report.created_at);

            const createdAt = new Date(report.created_at);
            if (!Number.isNaN(createdAt.getTime())) {
                date.dateTime = createdAt.toISOString();
            }
        }

        const targetLink = node.querySelector('[data-target-link]');
        if (targetLink) {
            targetLink.textContent = profileName(target);
            targetLink.href = profileHref(report.target_id);
        }

        const details = node.querySelector('.reportDetails');
        if (details) {
            const text = String(report.details ?? '').trim();
            details.textContent = text;
            details.hidden = text === '';
        }

        const reporterNode = node.querySelector('.reportReporter');
        if (reporterNode) {
            reporterNode.textContent = reporter
                ? `Жалоба от ${profileName(reporter)}`
                : 'Жалобщик удалил аккаунт';
        }

        const open = node.querySelector('[data-action="open"]');
        if (open) open.dataset.reportId = report.id;

        elements.list.append(node);
    }
}

/* ------------------------------------------------------------------ */
/* Диалог рассмотрения                                                */
/* ------------------------------------------------------------------ */

function currentReport() {
    return state.activeId ? state.reports.get(state.activeId) ?? null : null;
}

function openReport(reportId) {
    const report = state.reports.get(reportId);
    if (!report || !elements.dialog) return;

    state.activeId = reportId;
    clearMessage();

    const target = report.target ?? {};
    const reporter = report.reporter ?? null;

    elements.detailTarget.textContent = profileName(target);
    elements.detailTarget.href = profileHref(report.target_id);
    elements.detailDecency.textContent = formatDecency(target.decency_score);
    elements.detailReporter.textContent = reporter
        ? profileName(reporter)
        : 'Аккаунт удалён';
    elements.detailCreated.textContent = formatDateTime(report.created_at);
    elements.detailReason.textContent = REASON_LABELS[report.reason] || 'Другое';

    const details = String(report.details ?? '').trim();
    elements.detailDetails.textContent = details || 'Описание не указано.';

    elements.decisionSeverity.value = String(report.severity ?? 1);
    elements.decisionNote.value = report.resolution_note ?? '';

    const statusLabel = STATUS_LABELS[report.status] || report.status;
    elements.dialogStatusHint.textContent = report.resolved_at
        ? `Сейчас: ${statusLabel}. Решение принято ${formatDateTime(report.resolved_at)}.`
        : `Сейчас: ${statusLabel}. Решение ещё не принято.`;

    elements.dialog.showModal();
}

async function handleResolution(status) {
    if (state.busy) return;

    const report = currentReport();
    if (!report) return;

    const severity = Number(elements.decisionSeverity.value) || 1;
    const note = elements.decisionNote.value.trim();

    state.busy = true;
    clearMessage();
    for (const button of elements.resolutionButtons) {
        button.disabled = true;
    }

    try {
        const { error } = await supabase.rpc('resolve_player_report', {
            p_report_id: report.id,
            p_status: status,
            p_severity: severity,
            p_note: note || null,
        });

        if (error) throw error;

        elements.dialog.close();
        toast(
            status === 'upheld'
                ? 'Жалоба подтверждена, баллы пересчитаны.'
                : 'Решение сохранено.',
            { type: 'info', duration: 3000 },
        );
        await loadReports();
    } catch (error) {
        console.error('[moderation] Не удалось сохранить решение:', error);
        showMessage(resolutionError(error));
    } finally {
        state.busy = false;
        for (const button of elements.resolutionButtons) {
            button.disabled = false;
        }
    }
}

function resolutionError(error) {
    const message = String(error?.message ?? '');

    if (message.includes('flock:forbidden')) {
        return 'Недостаточно прав. Возможно, роль модератора была отозвана.';
    }

    if (message.includes('flock:report_not_found')) {
        return 'Жалоба не найдена. Обновите очередь.';
    }

    if (message.includes('flock:invalid_status') || message.includes('flock:invalid_severity')) {
        return 'Проверьте статус и тяжесть нарушения.';
    }

    if (message.includes('flock:note_too_long')) {
        return 'Комментарий слишком длинный (максимум 1000 символов).';
    }

    return 'Не удалось сохранить решение. Попробуйте ещё раз.';
}

/* ------------------------------------------------------------------ */
/* События и запуск                                                   */
/* ------------------------------------------------------------------ */

function bindEvents() {
    elements.list?.addEventListener('click', (event) => {
        const button = event.target.closest('[data-action="open"]');
        if (!button) return;

        const card = button.closest('[data-report-id]');
        if (!card) return;

        openReport(card.dataset.reportId);
    });

    elements.statusFilter?.addEventListener('change', () => {
        loadReports().catch((error) => {
            console.error('[moderation] Не удалось загрузить жалобы:', error);
            toast('Не удалось обновить очередь жалоб.', { type: 'error' });
        });
    });

    elements.refreshButton?.addEventListener('click', () => {
        loadReports().catch((error) => {
            console.error('[moderation] Не удалось загрузить жалобы:', error);
            toast('Не удалось обновить очередь жалоб.', { type: 'error' });
        });
    });

    elements.resolutionButtons?.forEach((button) => {
        button.addEventListener('click', () => handleResolution(button.dataset.resolution));
    });

    document.querySelectorAll('[data-close-dialog]').forEach((button) => {
        button.addEventListener('click', () => button.closest('dialog')?.close());
    });

    elements.dialog?.addEventListener('click', (event) => {
        if (event.target === elements.dialog) elements.dialog.close();
    });

    elements.dialog?.addEventListener('close', () => {
        state.activeId = null;
        clearMessage();
    });
}

async function initModeration(session) {
    state.user = session.user;

    if (!isSupabaseConfigured()) {
        showDenied();
        return;
    }

    const { data: isModerator, error } = await supabase.rpc('is_moderator');
    if (error || isModerator !== true) {
        if (error) console.warn('[moderation] Проверка роли не удалась:', error);
        showDenied();
        return;
    }

    showApp();
    bindEvents();

    try {
        await loadReports();
    } catch (error) {
        console.error('[moderation] Не удалось загрузить жалобы:', error);
        toast('Не удалось загрузить очередь жалоб. Обновите страницу.', {
            type: 'error',
            duration: 5000,
        });
    }
}

// Без активной сессии guard перенаправит на loginPage.html?next=moderationPage.html.
const session = await guardAuthenticatedPage();

if (session) {
    try {
        await initModeration(session);
    } catch (error) {
        console.error('[moderation] Не удалось открыть страницу модерации:', error);
        showDenied();
    }
}
