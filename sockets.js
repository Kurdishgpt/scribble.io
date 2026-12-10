const socketio = require('socket.io');

const Room = require('./controllers/Rooms');
const Canvas = require('./controllers/Canvas');
const Disconnect = require('./controllers/Disconnect');
const Game = require('./controllers/Game');

let onlineCountTimer = null;

function broadcastOnlineCount(io) {
    if (onlineCountTimer) return;
    onlineCountTimer = setTimeout(() => {
        onlineCountTimer = null;
        const count = io.of('/').sockets.size;
        io.emit('onlineCount', { count });
    }, 350);
    if (typeof onlineCountTimer.unref === 'function') {
        onlineCountTimer.unref();
    }
}

module.exports.init = (server) => {
    if (!global.games) global.games = {};
    if (!Array.isArray(global.publicQueue)) global.publicQueue = [];

    const io = socketio(server, {
        pingInterval: 15000,
        pingTimeout: 20000,
        cors: {
            origin: ['https://localhost', 'capacitor://localhost', 'https://scribble-io.ai.studio'],
            methods: ['GET', 'POST'],
            credentials: true,
        },
    });
    Room.startRoomJanitor(io);

    function touchRoom(socket) {
        if (socket.roomID && global.games[socket.roomID]) {
            global.games[socket.roomID].lastActivityAt = Date.now();
        }
    }

    function safeOn(socket, event, handler) {
        socket.on(event, (...args) => {
            try {
                const res = handler(...args);
                if (res && typeof res.catch === 'function') {
                    res.catch((err) => {
                        console.error(`[Socket:${event}]`, err);
                    });
                }
            } catch (err) {
                console.error(`[Socket:${event}]`, err);
            }
        });
    }

    io.on('connection', (socket) => {
        const authSession = socket.handshake && socket.handshake.auth && socket.handshake.auth.sessionId;
        const cleanAuthSession = Room.sanitizeSessionId(authSession);
        if (cleanAuthSession) {
            socket.sessionId = cleanAuthSession;
        }

        broadcastOnlineCount(io);

        safeOn(socket, 'registerSession', (data) => {
            const sid = Room.sanitizeSessionId(data && data.sessionId);
            if (sid) socket.sessionId = sid;
        });
        safeOn(socket, 'getOnlineCount', () => {
            socket.emit('onlineCount', { count: io.of('/').sockets.size });
        });
        safeOn(socket, 'newPrivateRoom', (player) => new Room(io, socket).createPrivateRoom(player));
        safeOn(socket, 'hostPublicRoom', (player) => new Room(io, socket).createPublicRoom(player));
        safeOn(socket, 'subscribeRoomDiscovery', async (filters) => { await new Room(io, socket).subscribeRoomDiscovery(filters); });
        safeOn(socket, 'unsubscribeRoomDiscovery', () => { new Room(io, socket).unsubscribeRoomDiscovery(); });
        safeOn(socket, 'quickJoinRoom', async (player) => { await new Room(io, socket).quickJoinRoom(player); });
        safeOn(socket, 'findPublicGame', async (player) => { await new Room(io, socket).findPublicGame(player); });
        safeOn(socket, 'cancelPublicSearch', () => new Room(io, socket).cancelPublicSearch());
        safeOn(socket, 'joinRoom', async (data) => { await new Room(io, socket).joinRoom(data); });
        safeOn(socket, 'rejoinRoom', async (data) => { await new Room(io, socket).rejoinRoom(data); });
        safeOn(socket, 'joinRandomRoom', async () => { await new Room(io, socket).joinRandomRoom(); });
        safeOn(socket, 'leaveRoom', () => new Disconnect(io, socket).onDisconnect({ immediate: true }));
        safeOn(socket, 'settingsUpdate', (data) => new Room(io, socket).updateSettings(data));
        safeOn(socket, 'updateProfile', (data) => new Room(io, socket).updateProfile(data));
        safeOn(socket, 'drawing', (data) => { touchRoom(socket); new Canvas(io, socket).broadcastDrawing(data); });
        safeOn(socket, 'drawingBatch', (batch) => { touchRoom(socket); new Canvas(io, socket).broadcastDrawingBatch(batch); });
        safeOn(socket, 'fillBackground', (data) => { touchRoom(socket); new Canvas(io, socket).fillBackground(data); });
        safeOn(socket, 'undoCanvas', (data) => { touchRoom(socket); new Canvas(io, socket).undoCanvas(data); });
        safeOn(socket, 'clearCanvas', () => { touchRoom(socket); new Canvas(io, socket).clearCanvas(); });
        safeOn(socket, 'startGame', async () => { touchRoom(socket); await new Game(io, socket).startGame(); });
        safeOn(socket, 'playAgain', async () => { touchRoom(socket); await new Game(io, socket).playAgain(); });
        safeOn(socket, 'returnToLobby', () => { touchRoom(socket); new Room(io, socket).returnToLobby(); });
        safeOn(socket, 'chooseWord', (data) => { touchRoom(socket); new Game(io, socket).handleChooseWord(data); });
        safeOn(socket, 'getPlayers', async () => { await new Game(io, socket).getPlayers(); });
        safeOn(socket, 'message', (data) => { touchRoom(socket); new Game(io, socket).onMessage(data); });
        safeOn(socket, 'disconnect', () => {
            socket.leave('roomDiscovery');
            new Disconnect(io, socket).onDisconnect({ immediate: false });
            broadcastOnlineCount(io);
        });
    });
    return io;
};
