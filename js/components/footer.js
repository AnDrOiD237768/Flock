export function renderFooter() {
    const footer = document.getElementById('footerContent');
    if (!footer) return;

    footer.innerHTML = `
        <p class="centerSectionFooter">FLOCK - service for matching teammates in all popular online games.</p>
    `;
}
