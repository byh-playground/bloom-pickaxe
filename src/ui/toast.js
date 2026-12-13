// Small toast stack for upgrades, expedition milestones, and connection
// changes. The region is aria-live polite; toasts are visual duplicates of
// events that also land in the HUD status line, so they never steal focus.
export function createToasts(region, { limit = 3, durationMs = 3600 } = {}) {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    function dismiss(node) {
        if (!node.isConnected) return;
        if (reducedMotion.matches) {
            node.remove();
            return;
        }
        node.dataset.leaving = 'true';
        setTimeout(() => node.remove(), 220);
    }

    function toast(title, detail = '', kind = 'info') {
        const node = document.createElement('div');
        node.className = 'toast';
        node.dataset.kind = kind;
        const heading = document.createElement('strong');
        heading.textContent = title;
        node.append(heading);
        if (detail) {
            const body = document.createElement('span');
            body.textContent = detail;
            node.append(body);
        }
        region.append(node);
        while (region.children.length > limit) region.firstElementChild.remove();
        setTimeout(() => dismiss(node), durationMs);
        return node;
    }

    return { toast };
}
