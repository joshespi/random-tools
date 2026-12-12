<?php
include 'includes/header.php';
?>

<div class="grid grid-cols-1 lg:grid-cols-5 gap-5">

    <!-- Left: canvas + templates -->
    <div class="lg:col-span-3 space-y-3">

        <div class="panel p-4">
            <canvas id="memeCanvas" class="w-full h-auto rounded-lg touch-none bg-black"></canvas>
        </div>

        <div class="flex flex-wrap gap-2">
            <button onclick="setAspect(1000,1000)" data-aspect="1000x1000"
                    class="aspect-btn seg-btn px-3 py-1.5 rounded-lg text-sm">
                Square
            </button>
            <button onclick="setAspect(1200,675)" data-aspect="1200x675"
                    class="aspect-btn seg-btn px-3 py-1.5 rounded-lg text-sm">
                Landscape
            </button>
            <button onclick="setAspect(800,1000)" data-aspect="800x1000"
                    class="aspect-btn seg-btn px-3 py-1.5 rounded-lg text-sm">
                Portrait
            </button>
        </div>

        <div class="panel overflow-hidden">
            <div class="panel-head">
                Templates
            </div>
            <div id="templateGrid" class="grid grid-cols-4 sm:grid-cols-5 gap-2 p-4"></div>
        </div>

        <div class="flex flex-wrap gap-2">
            <label class="cursor-pointer btn-xs">
                Upload background
                <input type="file" accept="image/*" class="hidden" onchange="handleUpload(event)">
            </label>
            <span class="px-1 py-1.5 text-xs text-subtle self-center">or paste / drop an image</span>
            <button onclick="resetAll()"
                    class="btn-ghost">
                Reset
            </button>
        </div>
    </div>

    <!-- Right: text layers -->
    <div class="lg:col-span-2 space-y-3">

        <div class="flex flex-wrap gap-2">
            <button onclick="addTextLayer('top')"
                    class="btn-sm">
                + Top text
            </button>
            <button onclick="addTextLayer('bottom')"
                    class="btn-sm">
                + Bottom text
            </button>
            <button onclick="addTextLayer('center')"
                    class="btn-sm">
                + Text
            </button>
        </div>

        <div class="panel overflow-hidden">
            <div class="panel-head">
                Text layers
            </div>
            <div id="layerList" class="divide-y divide-edge/60 max-h-52 overflow-y-auto"></div>
        </div>

        <div id="editorPanel" class="panel p-4"></div>

        <button onclick="downloadMeme()"
                class="w-full py-3 btn-cta text-lg">
            Download PNG
        </button>
    </div>
</div>

<script>
const TEMPLATES = [
    { id: 'white',   name: 'White',   type: 'color',    value: '#ffffff' },
    { id: 'black',   name: 'Black',   type: 'color',    value: '#000000' },
    { id: 'sunset',  name: 'Sunset',  type: 'gradient', stops: ['#f97316', '#db2777', '#4c1d95'] },
    { id: 'ocean',   name: 'Ocean',   type: 'gradient', stops: ['#0ea5e9', '#0369a1', '#082f49'] },
    { id: 'forest',  name: 'Forest',  type: 'gradient', stops: ['#22c55e', '#166534', '#052e14'] },
    { id: 'fire',    name: 'Fire',    type: 'gradient', stops: ['#facc15', '#ea580c', '#7f1d1d'] },
    { id: 'grid',    name: 'Grid',    type: 'pattern-grid' },
    { id: 'checker', name: 'Checker', type: 'pattern-checker' },
];

const canvas = document.getElementById('memeCanvas');
let bg = { ...TEMPLATES[0] };
let bgImage = null;
let layers = [];
let selectedId = null;
let nextId = 1;
let dragging = false;
let redrawQueued = false;
let dragOffset = { x: 0, y: 0 };
let currentAspect = '1000x1000';

canvas.width = 1000;
canvas.height = 1000;

function templatePreviewStyle(tpl) {
    if (tpl.type === 'color') return `background:${tpl.value};`;
    if (tpl.type === 'gradient') return `background:linear-gradient(135deg, ${tpl.stops.join(', ')});`;
    if (tpl.type === 'pattern-grid') return `background-color:#18181b; background-image:linear-gradient(#3f3f46 1px, transparent 1px), linear-gradient(90deg, #3f3f46 1px, transparent 1px); background-size:8px 8px;`;
    if (tpl.type === 'pattern-checker') return `background: repeating-conic-gradient(#27272a 0% 25%, #3f3f46 0% 50%) 0 0/10px 10px;`;
    return '';
}

function renderTemplateGrid() {
    const el = document.getElementById('templateGrid');
    el.innerHTML = TEMPLATES.map(tpl => `
        <button onclick="setBackground('${tpl.id}')" title="${tpl.name}"
                class="aspect-square rounded-lg border-2 transition-colors ${bg.id === tpl.id ? 'border-accent-strong' : 'border-edge hover:border-edge-hover'}"
                style="${templatePreviewStyle(tpl)}"></button>
    `).join('');
}

function setBackground(id) {
    const tpl = TEMPLATES.find(t => t.id === id);
    if (!tpl) return;
    bg = { ...tpl };
    bgImage = null;
    redraw();
    renderTemplateGrid();
}

function setAspect(w, h) {
    const scale = h / canvas.height;
    layers.forEach(l => { l.fontSize = Math.max(16, Math.round(l.fontSize * scale)); });
    canvas.width = w;
    canvas.height = h;
    currentAspect = w + 'x' + h;
    redraw();
    highlightAspect();
    updateEditorPanel();
}

function highlightAspect() {
    const buttons = document.querySelectorAll('.aspect-btn');
    setActiveButton(buttons, b => b.dataset.aspect === currentAspect);
}

function drawCover(ctx, img, w, h) {
    const ir = img.width / img.height;
    const cr = w / h;
    let sx, sy, sw, sh;
    if (ir > cr) { sh = img.height; sw = sh * cr; sx = (img.width - sw) / 2; sy = 0; }
    else { sw = img.width; sh = sw / cr; sx = 0; sy = (img.height - sh) / 2; }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
}

function drawBackground(ctx, w, h) {
    if (bg.type === 'color') {
        ctx.fillStyle = bg.value;
        ctx.fillRect(0, 0, w, h);
    } else if (bg.type === 'gradient') {
        const grad = ctx.createLinearGradient(0, 0, w, h);
        bg.stops.forEach((c, i) => grad.addColorStop(i / (bg.stops.length - 1), c));
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
    } else if (bg.type === 'pattern-grid') {
        ctx.fillStyle = '#18181b';
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = '#3f3f46';
        ctx.lineWidth = 1;
        const step = Math.max(20, Math.round(w / 25));
        for (let x = 0; x <= w; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
        for (let y = 0; y <= h; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
    } else if (bg.type === 'pattern-checker') {
        const size = Math.max(20, Math.round(w / 16));
        for (let y = 0, row = 0; y < h; y += size, row++) {
            for (let x = 0, col = 0; x < w; x += size, col++) {
                ctx.fillStyle = (row + col) % 2 === 0 ? '#27272a' : '#3f3f46';
                ctx.fillRect(x, y, size, size);
            }
        }
    } else if (bg.type === 'image' && bgImage) {
        drawCover(ctx, bgImage, w, h);
    } else {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, w, h);
    }
}

const MAX_TEXT_WIDTH = 0.9;

let fontGen = 0; // bumped when Anton finishes loading so cached layouts re-measure

// Wrapped lines + widest line, cached per layer until text, size, canvas width or font change.
function layoutLines(ctx, layer, w) {
    ctx.font = `${layer.fontSize}px Anton, Impact, sans-serif`;
    const key = layer.text + '|' + layer.fontSize + '|' + w + '|' + fontGen;
    if (layer.layout && layer.layout.key === key) return layer.layout;
    const maxW = w * MAX_TEXT_WIDTH;
    const out = [];
    layer.text.split('\n').forEach(para => {
        const words = para.split(' ');
        let line = '';
        words.flatMap(word => breakLongWord(ctx, word, maxW)).forEach(word => {
            const test = line ? line + ' ' + word : word;
            if (line && ctx.measureText(test).width > maxW) {
                out.push(line);
                line = word;
            } else {
                line = test;
            }
        });
        out.push(line);
    });
    const width = Math.max(...out.map(l => ctx.measureText(l || ' ').width));
    layer.layout = { key, lines: out, width };
    return layer.layout;
}

// Split a single word that can't fit on a line by itself into fitting chunks.
function breakLongWord(ctx, word, maxW) {
    if (ctx.measureText(word).width <= maxW) return [word];
    const parts = [];
    let chunk = '';
    for (const ch of word) {
        if (chunk && ctx.measureText(chunk + ch).width > maxW) {
            parts.push(chunk);
            chunk = ch;
        } else {
            chunk += ch;
        }
    }
    parts.push(chunk);
    return parts;
}

function measureLayerBox(ctx, layer, w, h) {
    const { lines, width: maxW } = layoutLines(ctx, layer, w);
    const lineHeight = layer.fontSize * 1.15;
    const totalH = lineHeight * lines.length;
    const cx = layer.xPct * w;
    const cy = layer.yPct * h;
    const boxW = maxW + 20;
    const boxH = totalH + 16;
    let boxX;
    if (layer.align === 'left') boxX = cx - 10;
    else if (layer.align === 'right') boxX = cx - boxW + 10;
    else boxX = cx - boxW / 2;
    return { x: boxX, y: cy - boxH / 2, w: boxW, h: boxH };
}

function drawLayers(ctx, w, h, forExport) {
    layers.forEach(layer => {
        const { lines } = layoutLines(ctx, layer, w);
        ctx.textAlign = layer.align;
        ctx.textBaseline = 'middle';
        const lineHeight = layer.fontSize * 1.15;
        const totalH = lineHeight * (lines.length - 1);
        const x = layer.xPct * w;
        const yStart = layer.yPct * h - totalH / 2;
        lines.forEach((line, i) => {
            const y = yStart + i * lineHeight;
            if (layer.stroke) {
                ctx.lineWidth = Math.max(2, layer.fontSize / 9);
                ctx.strokeStyle = layer.strokeColor;
                ctx.lineJoin = 'round';
                ctx.strokeText(line, x, y);
            }
            ctx.fillStyle = layer.color;
            ctx.fillText(line, x, y);
        });
        if (!forExport && layer.id === selectedId) {
            const box = measureLayerBox(ctx, layer, w, h);
            ctx.save();
            ctx.setLineDash([6, 4]);
            ctx.strokeStyle = '#dc2626';
            ctx.lineWidth = 1.5;
            ctx.strokeRect(box.x, box.y, box.w, box.h);
            ctx.restore();
        }
    });
}

function redraw(forExport) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawBackground(ctx, canvas.width, canvas.height);
    drawLayers(ctx, canvas.width, canvas.height, forExport);
}

function hitTest(ctx, px, py, w, h) {
    for (let i = layers.length - 1; i >= 0; i--) {
        const box = measureLayerBox(ctx, layers[i], w, h);
        if (px >= box.x && px <= box.x + box.w && py >= box.y && py <= box.y + box.h) return layers[i];
    }
    return null;
}

function getCanvasPos(e) {
    const rect = canvas.getBoundingClientRect();
    return {
        x: (e.clientX - rect.left) * (canvas.width / rect.width),
        y: (e.clientY - rect.top) * (canvas.height / rect.height),
    };
}

// Repaints the canvas and both side panels after selection or layer changes.
function refresh() {
    redraw();
    renderLayerList();
    updateEditorPanel();
}

function onPointerDown(e) {
    const pos = getCanvasPos(e);
    const ctx = canvas.getContext('2d');
    const hit = hitTest(ctx, pos.x, pos.y, canvas.width, canvas.height);
    if (hit) {
        selectedId = hit.id;
        dragging = true;
        dragOffset.x = pos.x - hit.xPct * canvas.width;
        dragOffset.y = pos.y - hit.yPct * canvas.height;
        canvas.setPointerCapture(e.pointerId);
    } else {
        selectedId = null;
    }
    refresh();
}

function onPointerMove(e) {
    if (!dragging) return;
    const layer = layers.find(l => l.id === selectedId);
    if (!layer) return;
    const pos = getCanvasPos(e);
    layer.xPct = Math.min(1, Math.max(0, (pos.x - dragOffset.x) / canvas.width));
    layer.yPct = Math.min(1, Math.max(0, (pos.y - dragOffset.y) / canvas.height));
    if (!redrawQueued) {
        redrawQueued = true;
        requestAnimationFrame(() => { redrawQueued = false; redraw(); });
    }
}

function onPointerUp() {
    dragging = false;
}

canvas.addEventListener('pointerdown', onPointerDown);
canvas.addEventListener('pointermove', onPointerMove);
canvas.addEventListener('pointerup', onPointerUp);
canvas.addEventListener('pointercancel', onPointerUp);

function addTextLayer(preset) {
    const presets = {
        top:    { text: 'TOP TEXT',    xPct: 0.5, yPct: 0.08 },
        bottom: { text: 'BOTTOM TEXT', xPct: 0.5, yPct: 0.92 },
        center: { text: 'TEXT',        xPct: 0.5, yPct: 0.5 },
    };
    const p = presets[preset] || presets.center;
    const layer = {
        id: String(nextId++),
        text: p.text,
        xPct: p.xPct,
        yPct: p.yPct,
        fontSize: Math.round(canvas.height * 0.09),
        color: '#ffffff',
        stroke: true,
        strokeColor: '#000000',
        align: 'center',
    };
    layers.push(layer);
    selectedId = layer.id;
    refresh();
}

function selectLayer(id) {
    selectedId = id;
    refresh();
    // refresh() rebuilds the list, so put keyboard focus back on the selected row.
    document.querySelector(`#layerList button[aria-pressed="true"]`)?.focus();
}

function deleteLayer(id) {
    layers = layers.filter(l => l.id !== id);
    if (selectedId === id) selectedId = null;
    refresh();
}

function updateLayer(field, value) {
    const layer = layers.find(l => l.id === selectedId);
    if (!layer) return;
    if (field === 'fontSize') layer.fontSize = parseInt(value, 10) || layer.fontSize;
    else layer[field] = value;
    redraw();
    if (field === 'text') renderLayerList();
    if (field === 'align') {
        setActiveButton(document.querySelectorAll('.align-btn'), b => b.dataset.align === value);
    }
}

function renderLayerList() {
    const el = document.getElementById('layerList');
    if (layers.length === 0) {
        el.innerHTML = '<div class="px-4 py-4 text-subtle text-sm">No text yet — add some above.</div>';
        return;
    }
    el.innerHTML = layers.map(l => `
        <div class="flex items-center gap-2 pr-4 transition-colors ${l.id === selectedId ? 'bg-raised/60' : 'hover:bg-raised/30'}">
            <button type="button" onclick="selectLayer('${l.id}')" aria-pressed="${l.id === selectedId}"
                    class="flex-1 min-w-0 w-full text-left pl-4 py-2.5 text-sm text-ink-soft truncate cursor-pointer">${escHtml(l.text.split('\n')[0] || '(empty)')}</button>
            <button type="button" onclick="deleteLayer('${l.id}')" aria-label="Delete layer"
                    class="w-7 h-7 flex items-center justify-center text-subtle hover:text-red-500 hover:bg-red-950/30 rounded transition-colors text-sm">
                &#x2715;
            </button>
        </div>
    `).join('');
}

function updateEditorPanel() {
    const el = document.getElementById('editorPanel');
    const layer = layers.find(l => l.id === selectedId);
    if (!layer) {
        el.innerHTML = '<p class="text-subtle text-sm">Select or add a text layer to edit it. Drag text on the canvas to reposition, or use the arrow keys (Delete removes it).</p>';
        return;
    }
    el.innerHTML = `
        <div class="space-y-3">
            <div>
                <label class="eyebrow">Text</label>
                <textarea rows="2" oninput="updateLayer('text', this.value)"
                          class="mt-1 input py-1.5 resize-none">${escHtml(layer.text)}</textarea>
            </div>
            <div class="flex items-center gap-3">
                <label class="eyebrow w-16 shrink-0">Size</label>
                <input type="range" min="16" max="200" value="${layer.fontSize}" oninput="updateLayer('fontSize', this.value)" class="flex-1">
            </div>
            <div class="flex items-center gap-4">
                <label class="flex items-center gap-2 text-xs text-subtle">
                    <span>Fill</span>
                    <input type="color" value="${layer.color}" oninput="updateLayer('color', this.value)" class="w-8 h-8 rounded bg-raised border border-edge-strong cursor-pointer">
                </label>
                <label class="flex items-center gap-2 text-xs text-subtle">
                    <input type="checkbox" ${layer.stroke ? 'checked' : ''} onchange="updateLayer('stroke', this.checked)" class="accent-accent-strong">
                    <span>Outline</span>
                    <input type="color" value="${layer.strokeColor}" oninput="updateLayer('strokeColor', this.value)" class="w-8 h-8 rounded bg-raised border border-edge-strong cursor-pointer">
                </label>
            </div>
            <div class="flex items-center gap-2">
                <span class="eyebrow mr-1">Align</span>
                ${['left', 'center', 'right'].map(a => `
                    <button onclick="updateLayer('align', '${a}')" data-align="${a}" aria-pressed="${layer.align === a}"
                            class="align-btn seg-btn px-3 py-1 rounded-lg text-xs text-muted hover:text-ink-soft">
                        ${a}
                    </button>
                `).join('')}
            </div>
            <button onclick="deleteLayer('${layer.id}')"
                    class="w-full px-3 py-1.5 btn-danger text-sm">
                Delete text
            </button>
        </div>`;
}

function loadImageFile(file) {
    if (!file || !file.type.startsWith('image/')) {
        showToast('Please choose an image file.', 'error');
        return;
    }
    const useImage = src => {
        bgImage = downscaleForExport(src);
        bg = { id: null, type: 'image' };
        redraw();
        renderTemplateGrid();
    };
    const fail = () => showToast('That image could not be opened.', 'error');
    const viaImageElement = () => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); useImage(img); };
        img.onerror = () => { URL.revokeObjectURL(url); fail(); };
        img.src = url;
    };
    if (typeof createImageBitmap === 'function') {
        createImageBitmap(file).then(useImage, viaImageElement);
    } else {
        viaImageElement();
    }
}

// Largest canvas dimension the page can export (the 1200x675 aspect).
const MAX_EXPORT_SIZE = 1200;

// Cached copy sized so drawCover never upscales at any export aspect (short side >= MAX_EXPORT_SIZE),
// so drag redraws don't rescale a full-resolution photo every frame. Returns the source if already small.
function downscaleForExport(src) {
    const scale = MAX_EXPORT_SIZE / Math.min(src.width, src.height);
    if (scale >= 1) return src;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(src.width * scale));
    c.height = Math.max(1, Math.round(src.height * scale));
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    if (src.close) src.close();
    return c;
}

function handleUpload(event) {
    loadImageFile(event.target.files[0]);
    event.target.value = '';
}

document.addEventListener('paste', e => {
    const item = [...(e.clipboardData?.items || [])].find(it => it.type.startsWith('image/'));
    if (item) { e.preventDefault(); loadImageFile(item.getAsFile()); }
});

// Page-wide so a near miss doesn't make the browser open the image and leave the page.
// Text dragged into a text field keeps the browser default, so it still inserts.
const isNativeTextDrop = e => isTypingTarget(e.target) && ![...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragover', e => { if (!isNativeTextDrop(e)) e.preventDefault(); });
document.addEventListener('drop', e => {
    if (isNativeTextDrop(e)) return;
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) loadImageFile(file);
});

document.addEventListener('keydown', e => {
    const layer = layers.find(l => l.id === selectedId);
    if (!layer || isTypingTarget(e.target)) return;
    const step = e.shiftKey ? 0.02 : 0.005;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key]) {
        e.preventDefault();
        layer.xPct = Math.min(1, Math.max(0, layer.xPct + moves[e.key][0]));
        layer.yPct = Math.min(1, Math.max(0, layer.yPct + moves[e.key][1]));
        redraw();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteLayer(layer.id);
    }
});

async function resetAll() {
    if (!await confirmAction('Clear all text and reset the background?', 'Clear')) return;
    bg = { ...TEMPLATES[0] };
    bgImage = null;
    layers = [];
    selectedId = null;
    renderTemplateGrid();
    refresh();
}

function memeFilename() {
    const first = layers.find(l => l.text.trim());
    const slug = first ? first.text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) : '';
    return (slug || 'meme') + '.png';
}

function downloadMeme() {
    redraw(true);
    canvas.toBlob(blob => {
        downloadBlob(blob, memeFilename());
        redraw();
    }, 'image/png');
}

renderTemplateGrid();
highlightAspect();
refresh();
if (document.fonts) {
    document.fonts.load('160px Anton').then(() => { fontGen++; redraw(); }).catch(() => {});
}
</script>

<?php include 'includes/footer.php'; ?>
