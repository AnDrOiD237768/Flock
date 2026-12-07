export function renderFooter() {
    const footer = document.getElementById('footerContent');
    if (!footer) return;

    footer.innerHTML = `
        <p class="centerSectionFooter">Flock — сервис подбора тиммейтов для популярных онлайн-игр.</p>
    `;
}
