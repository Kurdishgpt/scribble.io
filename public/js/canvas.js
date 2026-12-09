/* global socket */
(function initWenaKeshCanvas() {
    const MAX_LOCAL_STROKES = 8000;
    const MAX_OUTBOUND_CHUNK = 60;
    const MIN_STEP_CSS_PX = 1.6;
    const BATCH_INTERVAL_MS = 28;

    const sketchpadDiv = document.getElementById('sketchpad');
    if (!sketchpadDiv) return;

    const brushPickerBtn = document.getElementById('brushPickerBtn');
    const brushPalette = document.getElementById('brushPalette');
    const brushItems = Array.from(document.querySelectorAll('.brush-palette .brush-item'));
    const clearCanvasBtn = document.getElementById('clearCanvas');
    const undoBtn = document.getElementById('undoBtn');
    const fillBgBtn = document.getElementById('fillBgBtn');
    const pencilBtn = document.getElementById('pencilTool');
    const colorPickerBtn = document.getElementById('colorPickerBtn');
    const colorPalette = document.getElementById('colorPalette');
    const paletteColors = Array.from(document.querySelectorAll('.palette-color'));

    // Ensure clean single <canvas> element inside #sketchpad
    let canvas = sketchpadDiv.querySelector('canvas');
    if (!canvas) {
        canvas = document.createElement('canvas');
        sketchpadDiv.appendChild(canvas);
    }
    canvas.style.touchAction = 'none';
    canvas.style.display = 'block';
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true }) || canvas.getContext('2d');

    function makeTurnUid() {
        return Math.random().toString(36).slice(2, 7);
    }

    const state = {
        readOnly: window.pendingCanvasReadOnly !== false,
        lineColor: '#000000',
        lineSize: 5,
        cssW: 0,
        cssH: 0,
        dpr: 1,
        turnUid: makeTurnUid(),
        strokeSeq: 0,
        activeStroke: null,
        cachedRect: null,
    };

    const localHistory = [];
    const undoneStrokeIds = new Set();
    let outboundBatch = [];
    let batchRafId = 0;
    let lastBatchFlushAt = 0;
    let resizeRafId = 0;
    let resizeDebounceTimer = null;

    function nextActionId() {
        state.strokeSeq += 1;
        return `${state.turnUid}_${state.strokeSeq}`;
    }

    function normalizeHexColor(raw, fallback = '#000000') {
        if (typeof raw !== 'string') return fallback;
        const trimmed = raw.trim().toLowerCase();
        if (/^#[0-9a-f]{6}$/.test(trimmed) || /^#[0-9a-f]{8}$/.test(trimmed)) {
            return trimmed;
        }
        if (/^#[0-9a-f]{3}$/.test(trimmed)) {
            return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
        }
        return fallback;
    }

    function getLineScale(w) {
        return Math.max(0.65, Math.min(1.25, (w || 700) / 700));
    }

    function fillCanvasBitmap(color = '#ffffff') {
        if (!ctx || !canvas.width || !canvas.height) return;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = normalizeHexColor(color, '#ffffff');
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.restore();
    }

    function clearCanvasBitmap() {
        fillCanvasBitmap('#ffffff');
    }

    function applyStrokeStyle(color, lineSize) {
        const w = state.cssW || canvas.clientWidth || 700;
        ctx.strokeStyle = color || '#000000';
        ctx.fillStyle = color || '#000000';
        ctx.lineWidth = Math.max(1, (Number(lineSize) || 5) * getLineScale(w));
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
    }

    function drawSegment(stroke, applyStyle = true) {
        if (!ctx || !stroke || stroke.type === 'fill' || !stroke.start || !stroke.end) return;
        const w = state.cssW || sketchpadDiv.clientWidth;
        const h = state.cssH || sketchpadDiv.clientHeight;
        if (!w || !h) return;

        if (applyStyle) {
            applyStrokeStyle(stroke.lineColor, stroke.lineSize);
        }

        const x1 = stroke.start.x * w;
        const y1 = stroke.start.y * h;
        const x2 = stroke.end.x * w;
        const y2 = stroke.end.y * h;

        if (Math.abs(x2 - x1) < 0.05 && Math.abs(y2 - y1) < 0.05) {
            ctx.beginPath();
            ctx.arc(x1, y1, Math.max(0.75, ctx.lineWidth * 0.5), 0, Math.PI * 2);
            ctx.fill();
            return;
        }

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
    }

    function redrawAllHistory() {
        if (!ctx || !canvas.width || !canvas.height) return;

        // Start painting from the most recent background fill (if any) for O(1) background restore
        let startIdx = 0;
        let bgColor = '#ffffff';
        for (let i = localHistory.length - 1; i >= 0; i -= 1) {
            const item = localHistory[i];
            if (item && item.type === 'fill') {
                bgColor = normalizeHexColor(item.lineColor, '#ffffff');
                startIdx = i + 1;
                break;
            }
        }

        fillCanvasBitmap(bgColor);
        if (startIdx >= localHistory.length) return;

        const w = state.cssW || sketchpadDiv.clientWidth;
        const h = state.cssH || sketchpadDiv.clientHeight;
        if (!w || !h) return;

        // Batch identical color+size consecutive segments into a single path
        let curColor = '';
        let curSize = -1;
        let pathOpen = false;
        let lastEndX = NaN;
        let lastEndY = NaN;
        const scale = getLineScale(w);

        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        for (let i = startIdx; i < localHistory.length; i += 1) {
            const s = localHistory[i];
            if (!s || s.type === 'fill' || !s.start || !s.end) continue;
            const c = s.lineColor || '#000000';
            const sz = Number(s.lineSize) || 5;
            const x1 = s.start.x * w;
            const y1 = s.start.y * h;
            const x2 = s.end.x * w;
            const y2 = s.end.y * h;

            if (Math.abs(x2 - x1) < 0.05 && Math.abs(y2 - y1) < 0.05) {
                if (pathOpen) {
                    ctx.stroke();
                    pathOpen = false;
                }
                const lw = Math.max(1, sz * scale);
                ctx.fillStyle = c;
                ctx.beginPath();
                ctx.arc(x1, y1, Math.max(0.75, lw * 0.5), 0, Math.PI * 2);
                ctx.fill();
                // Reset cached stroke style so subsequent segments always apply strokeStyle/lineWidth
                curColor = '';
                curSize = -1;
                lastEndX = NaN;
                lastEndY = NaN;
                continue;
            }

            if (c !== curColor || sz !== curSize) {
                if (pathOpen) {
                    ctx.stroke();
                    pathOpen = false;
                }
                curColor = c;
                curSize = sz;
                ctx.strokeStyle = c;
                ctx.lineWidth = Math.max(1, sz * scale);
                ctx.beginPath();
                pathOpen = true;
                lastEndX = NaN;
                lastEndY = NaN;
            } else if (!pathOpen) {
                ctx.beginPath();
                pathOpen = true;
            }

            if (Math.abs(x1 - lastEndX) > 0.35 || Math.abs(y1 - lastEndY) > 0.35 || Number.isNaN(lastEndX)) {
                ctx.moveTo(x1, y1);
            }
            ctx.lineTo(x2, y2);
            lastEndX = x2;
            lastEndY = y2;
        }

        if (pathOpen) {
            ctx.stroke();
        }
    }

    function pushHistory(action) {
        if (localHistory.length >= MAX_LOCAL_STROKES) {
            localHistory.shift();
        }
        localHistory.push(action);
    }

    function removeStrokeFromHistory(targetId) {
        if (targetId === undefined) {
            if (localHistory.length === 0) return false;
            localHistory.pop();
            return true;
        }
        let removed = false;
        while (localHistory.length > 0 && localHistory[localHistory.length - 1].strokeId === targetId) {
            localHistory.pop();
            removed = true;
        }
        // Fallback: remove any non-adjacent segments matching targetId (e.g., network reordering)
        for (let i = localHistory.length - 1; i >= 0; i -= 1) {
            if (localHistory[i] && localHistory[i].strokeId === targetId) {
                localHistory.splice(i, 1);
                removed = true;
            }
        }
        return removed;
    }

    function flushOutboundBatch(force = false) {
        if (batchRafId) {
            cancelAnimationFrame(batchRafId);
            batchRafId = 0;
        }
        if (outboundBatch.length === 0) return;
        const now = performance.now();
        if (!force && (now - lastBatchFlushAt) < BATCH_INTERVAL_MS) {
            batchRafId = requestAnimationFrame(() => flushOutboundBatch(false));
            return;
        }
        lastBatchFlushAt = now;
        const payload = outboundBatch;
        outboundBatch = [];
        for (let offset = 0; offset < payload.length; offset += MAX_OUTBOUND_CHUNK) {
            const chunk = payload.slice(offset, offset + MAX_OUTBOUND_CHUNK);
            if (chunk.length === 1) {
                socket.emit('drawing', chunk[0]);
            } else if (chunk.length > 1) {
                socket.emit('drawingBatch', chunk);
            }
        }
    }

    function queueOutboundStroke(stroke) {
        outboundBatch.push(stroke);
        if (outboundBatch.length >= 24) {
            flushOutboundBatch(true);
            return;
        }
        if (!batchRafId) {
            batchRafId = requestAnimationFrame(() => flushOutboundBatch(false));
        }
    }

    function replayStrokes(strokes) {
        if (!Array.isArray(strokes) || strokes.length === 0) return;
        const w = state.cssW || sketchpadDiv.clientWidth;
        const h = state.cssH || sketchpadDiv.clientHeight;
        let lastColor = '';
        let lastSize = -1;

        for (let i = 0; i < strokes.length; i += 1) {
            const s = strokes[i];
            if (!s) continue;
            if (s.strokeId !== undefined && undoneStrokeIds.has(s.strokeId)) continue;

            if (s.type === 'fill') {
                const fillColor = normalizeHexColor(s.lineColor, '#ffffff');
                pushHistory({
                    type: 'fill',
                    lineColor: fillColor,
                    strokeId: s.strokeId,
                });
                if (w && h) {
                    fillCanvasBitmap(fillColor);
                    lastColor = '';
                    lastSize = -1;
                }
                continue;
            }

            if (!s.start || !s.end) continue;
            pushHistory(s);
            if (w && h) {
                const c = s.lineColor || '#000000';
                const sz = Number(s.lineSize) || 5;
                if (c !== lastColor || sz !== lastSize) {
                    applyStrokeStyle(c, sz);
                    lastColor = c;
                    lastSize = sz;
                }
                drawSegment(s, false);
            }
        }
    }
    window.replayStrokes = replayStrokes;

    function resizeCanvas() {
        if (resizeRafId) cancelAnimationFrame(resizeRafId);
        resizeRafId = requestAnimationFrame(() => {
            resizeRafId = 0;
            const rect = sketchpadDiv.getBoundingClientRect();
            const w = Math.floor(rect.width);
            const h = Math.floor(rect.height);
            if (w <= 0 || h <= 0 || sketchpadDiv.offsetParent === null) return;

            const isLowMemDevice = Boolean(navigator.deviceMemory && navigator.deviceMemory <= 2);
            const dpr = isLowMemDevice ? 1 : Math.min(window.devicePixelRatio || 1, 2);
            state.cachedRect = null;

            if (state.cssW === w && state.cssH === h && state.dpr === dpr
                && canvas.width === Math.round(w * dpr)
                && canvas.height === Math.round(h * dpr)) {
                if (Array.isArray(window.pendingStrokes) && window.pendingStrokes.length > 0) {
                    const queued = window.pendingStrokes.splice(0);
                    replayStrokes(queued);
                }
                return;
            }

            state.cssW = w;
            state.cssH = h;
            state.dpr = dpr;

            canvas.style.width = `${w}px`;
            canvas.style.height = `${h}px`;
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);

            if (ctx) {
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            }

            if (Array.isArray(window.pendingStrokes) && window.pendingStrokes.length > 0) {
                const queued = window.pendingStrokes.splice(0);
                for (let i = 0; i < queued.length; i += 1) {
                    if (queued[i]) pushHistory(queued[i]);
                }
            }
            redrawAllHistory();
        });
    }
    window.resizeCanvas = resizeCanvas;

    let sketchpadObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
        sketchpadObserver = new ResizeObserver(() => {
            clearTimeout(resizeDebounceTimer);
            resizeDebounceTimer = setTimeout(resizeCanvas, 50);
        });
        sketchpadObserver.observe(sketchpadDiv);
    }

    window.addEventListener('resize', () => {
        state.cachedRect = null;
        clearTimeout(resizeDebounceTimer);
        resizeDebounceTimer = setTimeout(resizeCanvas, 90);
    }, { passive: true });

    window.addEventListener('scroll', () => {
        state.cachedRect = null;
    }, { passive: true });

    window.addEventListener('pagehide', () => {
        flushOutboundBatch(true);
    }, { passive: true });

    window.addEventListener('beforeunload', () => {
        if (sketchpadObserver) {
            sketchpadObserver.disconnect();
            sketchpadObserver = null;
        }
        clearTimeout(resizeDebounceTimer);
        if (resizeRafId) cancelAnimationFrame(resizeRafId);
        if (batchRafId) cancelAnimationFrame(batchRafId);
    });

    /* ── Compatibility pad API (`window.pad`) ──────────────────────────── */
    const pad = {
        get readOnly() { return state.readOnly; },
        set readOnly(val) { this.setReadOnly(val); },
        get sketching() { return Boolean(state.activeStroke); },
        setReadOnly(val) {
            state.readOnly = Boolean(val);
            canvas.style.cursor = state.readOnly ? 'default' : 'crosshair';
            if (state.readOnly && state.activeStroke) {
                flushOutboundBatch(true);
                state.activeStroke = null;
            }
        },
        setLineColor(color) {
            state.lineColor = normalizeHexColor(color, '#000000');
        },
        setLineSize(size) {
            const n = Number(size);
            state.lineSize = Number.isFinite(n) ? Math.min(60, Math.max(1, n)) : 5;
        },
        drawLine(startPx, endPx, opts = {}) {
            const w = state.cssW || canvas.clientWidth || 1;
            const h = state.cssH || canvas.clientHeight || 1;
            const stroke = {
                type: 'stroke',
                start: { x: startPx.x / w, y: startPx.y / h },
                end: { x: endPx.x / w, y: endPx.y / h },
                lineColor: normalizeHexColor(opts && opts.color, state.lineColor),
                lineSize: (opts && opts.size) || state.lineSize,
                strokeId: (opts && opts.strokeId) || nextActionId(),
            };
            pushHistory(stroke);
            drawSegment(stroke, true);
        },
        fillBackground(color, emitToServer = true) {
            if (emitToServer && state.readOnly) return false;
            state.activeStroke = null;
            flushOutboundBatch(true);

            const fillColor = normalizeHexColor(color !== undefined ? color : state.lineColor, '#ffffff');
            const last = localHistory.length > 0 ? localHistory[localHistory.length - 1] : null;
            if (localHistory.length === 0 && fillColor === '#ffffff') return false;
            if (last && last.type === 'fill' && normalizeHexColor(last.lineColor, '') === fillColor) return false;

            const strokeId = nextActionId();
            const action = {
                type: 'fill',
                lineColor: fillColor,
                strokeId,
            };

            pushHistory(action);
            fillCanvasBitmap(fillColor);

            if (emitToServer && !state.readOnly) {
                socket.emit('fillBackground', { lineColor: fillColor, strokeId });
            }
            return true;
        },
        clear() {
            outboundBatch = [];
            if (batchRafId) {
                cancelAnimationFrame(batchRafId);
                batchRafId = 0;
            }
            localHistory.length = 0;
            undoneStrokeIds.clear();
            window.pendingStrokes = [];
            state.activeStroke = null;
            state.turnUid = makeTurnUid();
            state.strokeSeq = 0;
            clearCanvasBitmap();
        },
        undo(emitToServer = true) {
            if (emitToServer && state.readOnly) return false;
            state.activeStroke = null;
            flushOutboundBatch(true);
            if (localHistory.length === 0) return false;

            const last = localHistory[localHistory.length - 1];
            const targetId = last && last.strokeId !== undefined ? last.strokeId : undefined;
            if (targetId !== undefined) {
                if (undoneStrokeIds.has(targetId)) {
                    removeStrokeFromHistory(targetId);
                    redrawAllHistory();
                    return false;
                }
                undoneStrokeIds.add(targetId);
            }

            removeStrokeFromHistory(targetId);
            redrawAllHistory();

            if (emitToServer && !state.readOnly) {
                socket.emit('undoCanvas', targetId !== undefined ? { strokeId: targetId } : {});
            }
            return true;
        },
        resize() {
            resizeCanvas();
        },
    };
    window.pad = pad;
    pad.setReadOnly(window.pendingCanvasReadOnly !== false);

    /* ── Unified Pointer / Touch Drawing ───────────────────────────────── */
    function getRect() {
        if (!state.cachedRect) {
            state.cachedRect = canvas.getBoundingClientRect();
        }
        return state.cachedRect;
    }

    function toNorm(clientX, clientY, rect) {
        const w = rect.width || 1;
        const h = rect.height || 1;
        return {
            x: Math.max(-0.02, Math.min(1.02, (clientX - rect.left) / w)),
            y: Math.max(-0.02, Math.min(1.02, (clientY - rect.top) / h)),
        };
    }

    function startStroke(pointerId, clientX, clientY) {
        if (state.readOnly) return;
        state.cachedRect = canvas.getBoundingClientRect();
        const rect = state.cachedRect;
        if (!rect.width || !rect.height) return;

        const n = toNorm(clientX, clientY, rect);
        if (n.x < 0 || n.x > 1 || n.y < 0 || n.y > 1) return;

        const strokeId = nextActionId();

        state.activeStroke = {
            pointerId,
            strokeId,
            lastX: n.x,
            lastY: n.y,
            lastCssX: clientX,
            lastCssY: clientY,
            hasMoved: false,
        };

        // Render immediate tap dot locally so start feels instantaneous
        const dotStroke = {
            start: { x: n.x, y: n.y },
            end: { x: n.x, y: n.y },
            lineColor: state.lineColor,
            lineSize: state.lineSize,
            strokeId,
        };
        applyStrokeStyle(state.lineColor, state.lineSize);
        drawSegment(dotStroke, false);
        pushHistory(dotStroke);
        queueOutboundStroke(dotStroke);
    }

    function moveStroke(pointerId, clientX, clientY) {
        const active = state.activeStroke;
        if (state.readOnly || !active || active.pointerId !== pointerId) return;

        const dx = clientX - active.lastCssX;
        const dy = clientY - active.lastCssY;
        if ((dx * dx + dy * dy) < (MIN_STEP_CSS_PX * MIN_STEP_CSS_PX)) return;

        const rect = getRect();
        const n = toNorm(clientX, clientY, rect);

        const seg = {
            start: { x: active.lastX, y: active.lastY },
            end: { x: n.x, y: n.y },
            lineColor: state.lineColor,
            lineSize: state.lineSize,
            strokeId: active.strokeId,
        };

        drawSegment(seg, false);
        pushHistory(seg);
        queueOutboundStroke(seg);

        active.lastX = n.x;
        active.lastY = n.y;
        active.lastCssX = clientX;
        active.lastCssY = clientY;
        active.hasMoved = true;
    }

    function endStroke(pointerId, clientX, clientY) {
        const active = state.activeStroke;
        if (!active || active.pointerId !== pointerId) return;

        if (!state.readOnly && typeof clientX === 'number' && typeof clientY === 'number') {
            const dx = clientX - active.lastCssX;
            const dy = clientY - active.lastCssY;
            if ((dx * dx + dy * dy) >= 0.5) {
                const rect = getRect();
                const n = toNorm(clientX, clientY, rect);
                const seg = {
                    start: { x: active.lastX, y: active.lastY },
                    end: { x: n.x, y: n.y },
                    lineColor: state.lineColor,
                    lineSize: state.lineSize,
                    strokeId: active.strokeId,
                };
                drawSegment(seg, false);
                pushHistory(seg);
                queueOutboundStroke(seg);
            }
        }

        state.activeStroke = null;
        flushOutboundBatch(true);
    }

    if (window.PointerEvent) {
        canvas.addEventListener('pointerdown', (e) => {
            if (state.readOnly) return;
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            e.preventDefault();
            try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* noop */ }
            startStroke(e.pointerId, e.clientX, e.clientY);
        }, { passive: false });

        canvas.addEventListener('pointermove', (e) => {
            if (!state.activeStroke || e.pointerId !== state.activeStroke.pointerId) return;
            e.preventDefault();
            const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
            if (events && events.length > 0) {
                for (let i = 0; i < events.length; i += 1) {
                    moveStroke(e.pointerId, events[i].clientX, events[i].clientY);
                }
            } else {
                moveStroke(e.pointerId, e.clientX, e.clientY);
            }
        }, { passive: false });

        const onPointerFinish = (e) => {
            if (!state.activeStroke || e.pointerId !== state.activeStroke.pointerId) return;
            endStroke(e.pointerId, e.clientX, e.clientY);
            try { canvas.releasePointerCapture(e.pointerId); } catch (_) { /* noop */ }
        };
        canvas.addEventListener('pointerup', onPointerFinish);
        canvas.addEventListener('pointercancel', onPointerFinish);
    } else {
        // Legacy fallback for browsers without PointerEvent
        canvas.addEventListener('mousedown', (e) => {
            if (state.readOnly || e.button !== 0) return;
            e.preventDefault();
            startStroke('mouse', e.clientX, e.clientY);
        });
        window.addEventListener('mousemove', (e) => {
            moveStroke('mouse', e.clientX, e.clientY);
        });
        window.addEventListener('mouseup', (e) => {
            endStroke('mouse', e.clientX, e.clientY);
        });
        canvas.addEventListener('touchstart', (e) => {
            if (state.readOnly || !e.touches[0]) return;
            e.preventDefault();
            startStroke('touch', e.touches[0].clientX, e.touches[0].clientY);
        }, { passive: false });
        canvas.addEventListener('touchmove', (e) => {
            if (!e.touches[0]) return;
            e.preventDefault();
            moveStroke('touch', e.touches[0].clientX, e.touches[0].clientY);
        }, { passive: false });
        canvas.addEventListener('touchend', (e) => {
            const t = e.changedTouches && e.changedTouches[0];
            endStroke('touch', t ? t.clientX : undefined, t ? t.clientY : undefined);
        });
    }

    /* ── Toolbar Controls ──────────────────────────────────────────────── */
    function closePalettes() {
        if (brushPalette) brushPalette.classList.add('d-none');
        if (colorPalette) colorPalette.classList.add('d-none');
    }

    function bindActionButton(el, handler) {
        if (!el) return;
        el.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            closePalettes();
            if (!state.readOnly) handler();
        });
        el.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                closePalettes();
                if (!state.readOnly) handler();
            }
        });
    }

    function setLineSize() {
        if (state.readOnly) return;
        const size = Number(this.dataset.linesize);
        pad.setLineSize(size);
        brushItems.forEach((b) => b.classList.remove('active'));
        this.classList.add('active');
        const dot = brushPickerBtn && brushPickerBtn.querySelector('.brush-dot');
        if (dot) {
            dot.style.width = `${Math.min(24, size)}px`;
            dot.style.height = `${Math.min(24, size)}px`;
        }
        if (brushPalette) brushPalette.classList.add('d-none');
    }

    if (brushPickerBtn && brushPalette) {
        brushPickerBtn.addEventListener('click', (e) => {
            if (state.readOnly) return;
            brushPalette.classList.toggle('d-none');
            if (colorPalette) colorPalette.classList.add('d-none');
            e.stopPropagation();
        });
    }
    brushItems.forEach((item) => item.addEventListener('click', setLineSize));

    if (colorPickerBtn && colorPalette) {
        colorPickerBtn.addEventListener('click', (e) => {
            if (state.readOnly) return;
            colorPalette.classList.toggle('d-none');
            if (brushPalette) brushPalette.classList.add('d-none');
            e.stopPropagation();
        });
    }

    paletteColors.forEach((color) => {
        color.addEventListener('click', function (e) {
            e.stopPropagation();
            if (state.readOnly) return;
            const c = this.dataset.color;
            pad.setLineColor(c);
            if (colorPickerBtn) colorPickerBtn.style.backgroundColor = c;
            if (colorPalette) colorPalette.classList.add('d-none');
        });
    });

    bindActionButton(pencilBtn, () => {
        pencilBtn.classList.add('active');
    });

    bindActionButton(fillBgBtn, () => {
        pad.fillBackground(state.lineColor, true);
    });

    bindActionButton(undoBtn, () => {
        pad.undo(true);
    });

    bindActionButton(clearCanvasBtn, () => {
        pad.clear();
        socket.emit('clearCanvas');
    });

    document.addEventListener('click', closePalettes);

    /* ── Chat toggle ───────────────────────────────────────────────────── */
    const chatToggleBtn = document.getElementById('chatToggle');
    const rightPanel = document.querySelector('.right-panel');

    if (chatToggleBtn && rightPanel && chatToggleBtn.dataset.bound !== '1') {
        chatToggleBtn.dataset.bound = '1';
        chatToggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const hidden = rightPanel.classList.toggle('panel-hidden');
            chatToggleBtn.classList.toggle('active', hidden);
            const label = hidden ? 'پیشاندانی چات' : 'شاردنەوەی چات';
            chatToggleBtn.title = label;
            chatToggleBtn.setAttribute('aria-label', label);
            requestAnimationFrame(() => setTimeout(resizeCanvas, 60));
        });
    }

    /* ── Socket Events ─────────────────────────────────────────────────── */
    socket.on('clearCanvas', () => {
        pad.clear();
    });

    socket.on('fillBackground', (data) => {
        if (!data || typeof data.lineColor !== 'string') return;
        if (data.strokeId !== undefined && undoneStrokeIds.has(data.strokeId)) return;
        const fillColor = normalizeHexColor(data.lineColor, '#ffffff');
        const last = localHistory.length > 0 ? localHistory[localHistory.length - 1] : null;
        if (data.strokeId !== undefined && last && last.strokeId === data.strokeId) return;

        pushHistory({
            type: 'fill',
            lineColor: fillColor,
            strokeId: data.strokeId,
        });
        fillCanvasBitmap(fillColor);
    });

    socket.on('drawing', (stroke) => {
        if (!stroke || !stroke.start || !stroke.end) return;
        if (stroke.strokeId !== undefined && undoneStrokeIds.has(stroke.strokeId)) return;
        pushHistory(stroke);
        drawSegment(stroke, true);
    });

    socket.on('drawingBatch', (batch) => {
        if (!Array.isArray(batch) || batch.length === 0) return;
        let lastColor = '';
        let lastSize = -1;
        for (let i = 0; i < batch.length; i += 1) {
            const stroke = batch[i];
            if (!stroke || !stroke.start || !stroke.end) continue;
            if (stroke.strokeId !== undefined && undoneStrokeIds.has(stroke.strokeId)) continue;
            pushHistory(stroke);
            const c = stroke.lineColor || '#000000';
            const sz = Number(stroke.lineSize) || 5;
            if (c !== lastColor || sz !== lastSize) {
                applyStrokeStyle(c, sz);
                lastColor = c;
                lastSize = sz;
            }
            drawSegment(stroke, false);
        }
    });

    socket.on('undoCanvas', (payload = {}) => {
        if (payload && payload.strokeId !== undefined) {
            const targetId = payload.strokeId;
            if (undoneStrokeIds.has(targetId)) return;
            undoneStrokeIds.add(targetId);
            if (removeStrokeFromHistory(targetId)) {
                redrawAllHistory();
            }
            return;
        }
        if (localHistory.length === 0) return;
        localHistory.pop();
        redrawAllHistory();
    });

    socket.on('disableCanvas', () => {
        window.pendingCanvasReadOnly = true;
        pad.setReadOnly(true);
        closePalettes();
        const toolsEl = document.querySelector('#tools');
        if (toolsEl) toolsEl.classList.add('d-none');
    });

    // Initial size sync once #gameZone is visible
    resizeCanvas();
}());
