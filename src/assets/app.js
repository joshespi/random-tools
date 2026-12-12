function escHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function loadJSON(key, isValid, fallback) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback();
        const parsed = JSON.parse(raw);
        return isValid(parsed) ? parsed : fallback();
    } catch { return fallback(); }
}

function saveJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

function pushCapped(arr, item, max) {
    arr.push(item);
    if (arr.length > max) arr.shift();
}

function renderCappedList(el, items, limit, mapFn, emptyHtml) {
    el.innerHTML = items.length === 0
        ? emptyHtml
        : items.slice(-limit).reverse().map(mapFn).join('');
}

function copyToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
        return navigator.clipboard.writeText(text);
    }
    return new Promise((resolve, reject) => {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch {}
        ta.remove();
        ok ? resolve() : reject(new Error('copy failed'));
    });
}

// Copies text and briefly swaps the button label to show the result.
function copyText(btn, text) {
    const flash = (label, cls) => {
        // Remember the real label once, so a second click mid-flash doesn't keep "copied".
        btn.dataset.label ??= btn.textContent;
        clearTimeout(btn.flashTimer);
        btn.classList.remove('text-accent', 'border-accent-deep', 'text-yellow-600');
        btn.textContent = label;
        btn.classList.add(...cls);
        btn.flashTimer = setTimeout(() => {
            btn.textContent = btn.dataset.label;
            btn.classList.remove(...cls);
        }, 1500);
    };
    copyToClipboard(text)
        .then(() => flash('copied', ['text-accent', 'border-accent-deep']))
        .catch(() => flash('press Ctrl+C', ['text-yellow-600']));
}

function isTypingTarget(el) {
    return !!el.closest('input, textarea, select, [contenteditable]');
}

function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 100);
}

// Space triggers the page's main action unless a control has focus.
function bindActionKey(btnId) {
    document.addEventListener('keydown', e => {
        if (e.key !== ' ' || isTypingTarget(e.target) || e.target.closest('button, a, summary, label, [role=button]')) return;
        const btn = document.getElementById(btnId);
        if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
    });
}

// Non-blocking replacement for alert(): a short status message at the bottom of the screen.
function showToast(message, kind) {
    let host = document.getElementById('toastHost');
    if (!host) {
        host = document.createElement('div');
        host.id = 'toastHost';
        host.setAttribute('role', 'status');
        host.setAttribute('aria-live', 'polite');
        host.className = 'fixed bottom-4 inset-x-0 z-[60] flex flex-col items-center gap-2 px-4 pointer-events-none';
        document.body.appendChild(host);
    }
    const t = document.createElement('div');
    t.className = 'pointer-events-auto max-w-sm rounded-lg border px-4 py-2.5 text-sm shadow-lg bg-sunken '
        + (kind === 'error' ? 'border-red-900 text-red-300' : 'border-edge-strong text-ink-soft');
    t.textContent = message;
    host.appendChild(t);
    setTimeout(() => t.remove(), 3500);
}

// Replacement for confirm()/prompt(). Resolves true/false for a confirm,
// or the entered string / null for a prompt (when opts.input is set).
function appDialog(opts) {
    return new Promise(resolve => {
        const d = document.createElement('dialog');
        d.className = 'rounded-xl border border-edge-strong bg-sunken text-ink p-0 w-[calc(100%-2rem)] max-w-sm backdrop:bg-black/60';
        const form = document.createElement('form');
        form.method = 'dialog';
        form.className = 'p-5 space-y-4';
        const msg = document.createElement('p');
        msg.className = 'text-sm text-ink-soft';
        msg.textContent = opts.message;
        form.appendChild(msg);
        let input = null;
        if (opts.input) {
            input = document.createElement('input');
            input.type = 'text';
            input.value = opts.defaultValue || '';
            input.setAttribute('aria-label', opts.message);
            input.className = 'input';
            form.appendChild(input);
        }
        const row = document.createElement('div');
        row.className = 'flex justify-end gap-2';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = 'Cancel';
        cancel.className = 'px-3 py-1.5 btn-secondary text-sm text-ink-dim transition-colors';
        const ok = document.createElement('button');
        ok.type = 'submit';
        ok.textContent = opts.confirmLabel || 'OK';
        ok.className = (opts.danger ? 'bg-red-800 hover:bg-red-700' : 'btn-cta')
            + ' px-3 py-1.5 rounded-lg text-sm text-white font-semibold transition-colors';
        row.append(cancel, ok);
        form.appendChild(row);
        d.appendChild(form);
        document.body.appendChild(d);

        let result = opts.input ? null : false;
        cancel.addEventListener('click', () => d.close());
        form.addEventListener('submit', () => { result = input ? input.value : true; });
        d.addEventListener('click', e => { if (e.target === d) d.close(); });
        d.addEventListener('close', () => { d.remove(); resolve(result); });
        d.showModal();
        (input || ok).focus();
        if (input) input.select();
    });
}

const confirmAction = (message, confirmLabel) =>
    appDialog({ message, confirmLabel: confirmLabel || 'Confirm', danger: true });
const promptText = (message, defaultValue) =>
    appDialog({ message, input: true, defaultValue });

// Marks which toggle button is pressed. The pressed look is CSS on [aria-pressed="true"] (see input.css).
function setActiveButton(buttons, isActive) {
    buttons.forEach(btn => btn.setAttribute('aria-pressed', isActive(btn)));
}

// Unbiased integer in [0, n): rejection sampling over crypto.getRandomValues.
function randInt(n) {
    const max = Math.floor(0x100000000 / n) * n;
    const buf = new Uint32Array(1);
    let x;
    do {
        crypto.getRandomValues(buf);
        x = buf[0];
    } while (x >= max);
    return x % n;
}

function prefersReducedMotion() {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Mobile nav toggle. Needs the header markup, so wait for the DOM.
if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', () => {
        const menuToggle = document.querySelector('.menu-toggle');
        menuToggle.addEventListener('click', () => {
            menuToggle.setAttribute('aria-expanded', menuToggle.getAttribute('aria-expanded') === 'false');
        });
        document.querySelector('.rail').addEventListener('keydown', e => {
            if (e.key === 'Escape' && menuToggle.getAttribute('aria-expanded') === 'true') {
                menuToggle.setAttribute('aria-expanded', 'false');
                menuToggle.focus();
            }
        });
    });
}

// Lets node --test load the pure helpers.
if (typeof module !== 'undefined') module.exports = { escHtml, randInt, prefersReducedMotion };
