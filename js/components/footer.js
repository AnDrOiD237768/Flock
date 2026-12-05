export function renderFooter() {
    const footer = document.getElementById('footerContent');
    if (!footer) return;

    footer.innerHTML = `
        <p class="centerSectionFooter">FLOCK - service for matching teammates in all popular online games.</p>
        <div class="contactsFooter">
            <p class="contacts"><a href="https://t.me/gamemaker16">Telegram</a></p>
            <p class="contacts"><a href="https://m.vk.com/nkm_games">VK</a></p>
        </div>
    `;
}
