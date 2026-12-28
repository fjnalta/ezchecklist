import { h, icon } from '../dom.js';

const KEY = 'ezchecklist-install-dismissed';
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
});

const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
// iPads identify themselves as Mac, but only they have a touch screen.
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

const dismissed = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };

/** Explains how to get the app onto the home screen, or offers to install it directly. */
export function installHint({ dismissible = false } = {}) {
    if (standalone() || (dismissible && dismissed())) return null;
    let content;
    if (isIos()) {
        content = h('ol', { class: 'steps' },
            h('li', {}, 'Tippe in Safari auf das Teilen-Symbol.'),
            h('li', {}, 'Wähle „Zum Home-Bildschirm“ und dann „Hinzufügen“.'),
            h('li', {}, 'Öffne ezChecklist vom Home-Bildschirm und melde dich dort einmal an.'));
    } else if (installPrompt) {
        content = h('div', {}, h('button', {
            type: 'button', class: 'button',
            onclick: async () => { await installPrompt.prompt(); installPrompt = null; el.remove(); },
        }, 'App installieren'));
    } else {
        return null;
    }
    const el = h('section', { class: 'card padded stack install' },
        h('div', { class: 'list-title' }, h('h2', { class: 'install-title' }, 'ezChecklist als App'),
            dismissible && h('button', {
                type: 'button', class: 'icon-button', 'aria-label': 'Hinweis ausblenden',
                onclick: () => { try { localStorage.setItem(KEY, '1'); } catch { /* storage disabled */ } el.remove(); },
            }, icon('close'))),
        content);
    return el;
}
