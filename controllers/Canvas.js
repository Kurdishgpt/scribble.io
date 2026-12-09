/* global games */
const MAX_STROKES_PER_TURN = 8000;
const MAX_BATCH_SEGMENTS = 80;

function isValidPoint(pt) {
    return pt
        && typeof pt.x === 'number'
        && typeof pt.y === 'number'
        && Number.isFinite(pt.x)
        && Number.isFinite(pt.y)
        && pt.x >= -0.05 && pt.x <= 1.05
        && pt.y >= -0.05 && pt.y <= 1.05;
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

function sanitizeStrokeId(raw) {
    if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
        return raw;
    }
    if (typeof raw === 'string' && raw.length > 0 && raw.length <= 32) {
        return raw;
    }
    return undefined;
}

function sanitizeStroke(data) {
    if (!data || !isValidPoint(data.start) || !isValidPoint(data.end)) return null;
    const color = normalizeHexColor(data.lineColor, '#000000');
    const rawSize = Number(data.lineSize);
    const lineSize = Number.isFinite(rawSize) ? Math.min(60, Math.max(1, rawSize)) : 5;
    const stroke = {
        start: {
            x: Math.round(data.start.x * 10000) / 10000,
            y: Math.round(data.start.y * 10000) / 10000,
        },
        end: {
            x: Math.round(data.end.x * 10000) / 10000,
            y: Math.round(data.end.y * 10000) / 10000,
        },
        lineColor: color,
        lineSize,
    };
    const strokeId = sanitizeStrokeId(data.strokeId);
    if (strokeId !== undefined) {
        stroke.strokeId = strokeId;
    }
    return stroke;
}

function pushTurnAction(game, action) {
    if (!Array.isArray(game.strokes)) game.strokes = [];
    if (game.strokes.length >= MAX_STROKES_PER_TURN) {
        game.strokes.shift();
    }
    game.strokes.push(action);
}

class Canvas {
    constructor(io, socket) {
        this.io = io;
        this.socket = socket;
    }

    broadcastDrawing(data) {
        const { socket } = this;
        const game = games[socket.roomID];
        /* Only the designated drawer may broadcast strokes during active drawing */
        if (!game || game.phase !== 'drawing' || game.drawer !== socket.id) return;

        const stroke = sanitizeStroke(data);
        if (!stroke) return;
        if (stroke.strokeId !== undefined && game.undoneStrokeIds instanceof Set && game.undoneStrokeIds.has(stroke.strokeId)) {
            return;
        }

        pushTurnAction(game, stroke);
        socket.broadcast.to(socket.roomID).emit('drawing', stroke);
    }

    broadcastDrawingBatch(batch) {
        const { socket } = this;
        const game = games[socket.roomID];
        if (!game || game.phase !== 'drawing' || game.drawer !== socket.id) return;
        if (!Array.isArray(batch) || batch.length === 0) return;

        const sanitized = [];
        const limit = Math.min(batch.length, MAX_BATCH_SEGMENTS);
        for (let i = 0; i < limit; i++) {
            const stroke = sanitizeStroke(batch[i]);
            if (stroke) {
                if (stroke.strokeId !== undefined && game.undoneStrokeIds instanceof Set && game.undoneStrokeIds.has(stroke.strokeId)) {
                    continue;
                }
                sanitized.push(stroke);
                pushTurnAction(game, stroke);
            }
        }
        if (sanitized.length > 0) {
            socket.broadcast.to(socket.roomID).emit('drawingBatch', sanitized);
        }
    }

    fillBackground(data) {
        const { socket } = this;
        const game = games[socket.roomID];
        if (!game || game.phase !== 'drawing' || game.drawer !== socket.id) return;
        if (!data || typeof data.lineColor !== 'string') return;

        if (!(game.undoneStrokeIds instanceof Set)) game.undoneStrokeIds = new Set();
        if (!Array.isArray(game.strokes)) game.strokes = [];

        const lineColor = normalizeHexColor(data.lineColor, '#ffffff');
        let strokeId = sanitizeStrokeId(data.strokeId);
        if (strokeId === undefined) {
            game.serverStrokeSeq = (game.serverStrokeSeq || 0) + 1;
            strokeId = `srv_${game.serverStrokeSeq}`;
        }

        if (game.undoneStrokeIds.has(strokeId)) return;
        const last = game.strokes.length > 0 ? game.strokes[game.strokes.length - 1] : null;
        if (last && last.type === 'fill' && (last.strokeId === strokeId || normalizeHexColor(last.lineColor, '') === lineColor)) {
            return;
        }
        if (game.strokes.some((s) => s && s.type === 'fill' && s.strokeId === strokeId)) {
            return;
        }

        const action = {
            type: 'fill',
            lineColor,
            strokeId,
        };
        pushTurnAction(game, action);
        socket.broadcast.to(socket.roomID).emit('fillBackground', action);
    }

    undoCanvas(data = {}) {
        const { socket } = this;
        const game = games[socket.roomID];
        if (!game || game.phase !== 'drawing' || game.drawer !== socket.id) return;
        if (!(game.undoneStrokeIds instanceof Set)) game.undoneStrokeIds = new Set();

        const requestedId = sanitizeStrokeId(data && data.strokeId);

        if (requestedId !== undefined) {
            // Idempotency: ignore duplicate undo events for an already-undone strokeId
            if (game.undoneStrokeIds.has(requestedId)) return;
            game.undoneStrokeIds.add(requestedId);

            if (!Array.isArray(game.strokes) || game.strokes.length === 0) return;

            let removed = false;
            while (game.strokes.length > 0 && game.strokes[game.strokes.length - 1].strokeId === requestedId) {
                game.strokes.pop();
                removed = true;
            }
            if (!removed) {
                const beforeLen = game.strokes.length;
                game.strokes = game.strokes.filter((s) => !s || s.strokeId !== requestedId);
                removed = game.strokes.length !== beforeLen;
            }
            if (!removed) return;

            socket.broadcast.to(socket.roomID).emit('undoCanvas', { strokeId: requestedId });
            return;
        }

        if (!Array.isArray(game.strokes) || game.strokes.length === 0) return;

        const last = game.strokes[game.strokes.length - 1];
        if (last && last.strokeId !== undefined) {
            const targetId = last.strokeId;
            if (game.undoneStrokeIds.has(targetId)) return;
            game.undoneStrokeIds.add(targetId);
            while (game.strokes.length > 0 && game.strokes[game.strokes.length - 1].strokeId === targetId) {
                game.strokes.pop();
            }
            socket.broadcast.to(socket.roomID).emit('undoCanvas', { strokeId: targetId });
        } else {
            game.strokes.pop();
            socket.broadcast.to(socket.roomID).emit('undoCanvas', { count: 1 });
        }
    }

    clearCanvas() {
        const { socket } = this;
        const game = games[socket.roomID];
        /* Only the designated drawer may clear the canvas during active drawing */
        if (!game || game.phase !== 'drawing' || game.drawer !== socket.id) return;
        game.strokes = [];
        game.undoneStrokeIds = new Set();
        socket.broadcast.to(socket.roomID).emit('clearCanvas');
    }
}

module.exports = Canvas;
