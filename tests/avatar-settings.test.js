const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const scoring = require('../scoring');
const Room = require('../controllers/Rooms');
const app = require('../app');

const EXPECTED_ANIMALS = [
    'bear',
    'panda',
    'fox',
    'cat',
    'dog',
    'rabbit',
    'lion',
    'tiger',
    'wolf',
    'monkey',
    'penguin',
    'koala',
    'elephant',
    'deer',
    'frog',
    'owl',
    'duck',
    'hamster',
    'raccoon',
    'giraffe',
];

function createMockIo() {
    const socketsMap = new Map();
    const adapterRooms = new Map();
    const emitted = [];

    const io = {
        of() {
            return {
                sockets: socketsMap,
                adapter: { rooms: adapterRooms },
            };
        },
        to(target) {
            return {
                emit(event, payload) {
                    emitted.push({ target, event, payload });
                },
            };
        },
        emit(event, payload) {
            emitted.push({ target: '*', event, payload });
        },
        _sockets: socketsMap,
        _adapterRooms: adapterRooms,
        _emitted: emitted,
    };

    function createSocket(id) {
        const socket = {
            id,
            roomID: null,
            player: null,
            join(roomID) {
                if (!adapterRooms.has(roomID)) adapterRooms.set(roomID, new Set());
                adapterRooms.get(roomID).add(id);
            },
            emit(event, payload) {
                emitted.push({ target: id, event, payload });
            },
        };
        socketsMap.set(id, socket);
        return socket;
    }

    return { io, createSocket, emitted };
}

describe('WenaKesh Animal Avatars & Advanced Settings', () => {
    beforeEach(() => {
        if (typeof global.games === 'undefined') global.games = {};
        Object.keys(global.games).forEach((k) => delete global.games[k]);
    });

    it('provides 20 valid cartoon animal SVG avatars on disk', () => {
        assert.ok(Array.isArray(scoring.VALID_ANIMAL_AVATARS));
        assert.equal(scoring.VALID_ANIMAL_AVATARS.length, 20);
        EXPECTED_ANIMALS.forEach((animal) => {
            assert.ok(scoring.VALID_ANIMAL_AVATARS.includes(animal), `Missing animal ${animal} in scoring`);
            const svgPath = path.join(__dirname, '..', 'public', 'images', 'avatars', `${animal}.svg`);
            assert.ok(fs.existsSync(svgPath), `Missing SVG asset: ${svgPath}`);
            const svgContent = fs.readFileSync(svgPath, 'utf8').trim();
            assert.match(svgContent, /^<svg[\s>]/i);
        });
    });

    it('validates and normalizes animal avatars via sanitizeAvatar()', () => {
        assert.equal(scoring.DEFAULT_AVATAR, 'images/avatars/bear.svg');
        EXPECTED_ANIMALS.forEach((animal) => {
            assert.equal(
                scoring.sanitizeAvatar(`images/avatars/${animal}.svg`),
                `images/avatars/${animal}.svg`,
            );
            assert.equal(
                scoring.sanitizeAvatar(`/images/avatars/${animal}.svg?v=2`),
                `images/avatars/${animal}.svg`,
            );
        });

        assert.equal(scoring.sanitizeAvatar('javascript:alert(1)'), scoring.DEFAULT_AVATAR);
        assert.equal(scoring.sanitizeAvatar('https://evil.example.com/avatar.svg'), scoring.DEFAULT_AVATAR);
        assert.equal(scoring.sanitizeAvatar('images/avatars/unknown-beast.svg'), scoring.DEFAULT_AVATAR);
        assert.equal(scoring.sanitizeAvatar(null), scoring.DEFAULT_AVATAR);
    });

    it('broadcasts live avatar and name updates across lobby, gameplay, and results phases', () => {
        const { io, createSocket, emitted } = createMockIo();
        const socket = createSocket('sock-player-1');
        socket.roomID = 'ROOM42';
        socket.player = {
            id: socket.id,
            name: 'Aria',
            avatar: 'images/avatars/bear.svg',
            score: 120,
        };

        const players = new Map();
        players.set(socket.id, {
            id: socket.id,
            sessionId: 'sess-1',
            name: 'Aria',
            avatar: 'images/avatars/bear.svg',
            score: 120,
            turnPoints: 20,
            guessedCorrectly: false,
            joinedAt: 1,
        });

        global.games.ROOM42 = {
            id: 'ROOM42',
            ownerId: socket.id,
            phase: 'lobby',
            players,
            lastEndSnapshot: null,
            lastActivityAt: Date.now(),
        };

        // 1. Lobby update
        new Room(io, socket).updateProfile({ avatar: 'images/avatars/fox.svg', name: 'Zana' });
        assert.equal(players.get(socket.id).avatar, 'images/avatars/fox.svg');
        assert.equal(players.get(socket.id).name, 'Zana');
        assert.equal(socket.player.avatar, 'images/avatars/fox.svg');
        assert.equal(socket.player.name, 'Zana');

        const lobbyEvt = emitted.find((e) => e.target === 'ROOM42' && e.event === 'updatePlayerList');
        assert.ok(lobbyEvt, 'Expected updatePlayerList broadcast');
        assert.equal(lobbyEvt.payload.players[0].avatar, 'images/avatars/fox.svg');
        assert.equal(lobbyEvt.payload.players[0].name, 'Zana');

        // 2. Active gameplay update
        emitted.length = 0;
        global.games.ROOM42.phase = 'drawing';
        new Room(io, socket).updateProfile({ avatar: 'images/avatars/owl.svg' });
        const sbEvt = emitted.find((e) => e.target === 'ROOM42' && e.event === 'updateScoreboard');
        assert.ok(sbEvt, 'Expected updateScoreboard broadcast during gameplay');
        assert.equal(sbEvt.payload.players[0].avatar, 'images/avatars/owl.svg');

        // 3. Game ended results snapshot update
        emitted.length = 0;
        global.games.ROOM42.phase = 'ended';
        global.games.ROOM42.lastEndSnapshot = {
            standings: [{ id: socket.id, name: 'Zana', avatar: 'images/avatars/owl.svg', score: 120 }],
            topThree: [{ id: socket.id, name: 'Zana', avatar: 'images/avatars/owl.svg', score: 120, rank: 1 }],
        };
        new Room(io, socket).updateProfile({ avatar: 'images/avatars/panda.svg', name: 'Darya' });

        const endEvt = emitted.find((e) => e.target === 'ROOM42' && e.event === 'endGamePlayersUpdate');
        assert.ok(endEvt, 'Expected endGamePlayersUpdate broadcast after game ended');
        assert.equal(endEvt.payload.standings[0].avatar, 'images/avatars/panda.svg');
        assert.equal(endEvt.payload.standings[0].name, 'Darya');
        assert.equal(global.games.ROOM42.lastEndSnapshot.topThree[0].avatar, 'images/avatars/panda.svg');
    });

    describe('Rendered HTML & Static Avatar Endpoints', () => {
        let server;
        let baseUrl;

        before(async () => {
            server = http.createServer(app);
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
            const addr = server.address();
            baseUrl = `http://127.0.0.1:${addr.port}`;
        });

        after(async () => {
            if (server) {
                await new Promise((resolve) => server.close(resolve));
            }
        });

        it('renders Settings modal controls, Avatar modal, and theme bootstrap script on /', async () => {
            const res = await fetch(`${baseUrl}/`);
            assert.equal(res.status, 200);
            const html = await res.text();

            [
                'id="settingsModal"',
                'id="prefSoundSwitch"',
                'id="prefMusicSwitch"',
                'id="prefSoundVolume"',
                'id="prefMusicVolume"',
                'id="prefVibrationSwitch"',
                'id="prefAnimationsSwitch"',
                'id="prefReduceMotionSwitch"',
                'id="prefShowNamesSwitch"',
                'id="prefThemeLightBtn"',
                'id="prefThemeDarkBtn"',
                'id="prefLangEnBtn"',
                'id="prefLangKuBtn"',
                'id="resetSettingsBtn"',
                'id="avatarModal"',
                'id="animalAvatarGrid"',
                'id="confirmAvatarBtn"',
                'images/avatars/bear.svg',
            ].forEach((token) => {
                assert.ok(html.includes(token), `Expected rendered HTML to include ${token}`);
            });
        });

        it('serves all 20 animal avatar SVG endpoints with 200 OK', async () => {
            const responses = await Promise.all(
                EXPECTED_ANIMALS.map((animal) => fetch(`${baseUrl}/images/avatars/${animal}.svg`)),
            );
            responses.forEach((res, idx) => {
                assert.equal(res.status, 200, `Expected 200 for ${EXPECTED_ANIMALS[idx]}.svg`);
                const contentType = res.headers.get('content-type') || '';
                assert.match(contentType, /svg/i);
            });
        });
    });
});
