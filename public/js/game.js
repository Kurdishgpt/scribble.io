/* global animateCSS, language */
if (typeof socket === 'undefined' && typeof io === 'function') {
    window.socket = io();
}

function sfxPlay(name, opts) {
    if (window.wkAudio && typeof window.wkAudio.playSfx === 'function') {
        window.wkAudio.playSfx(name, opts);
    }
}

function sfxStop(name) {
    if (window.wkAudio && typeof window.wkAudio.stopSfx === 'function') {
        window.wkAudio.stopSfx(name);
    }
}

function gameAudioScreen(screenName, opts) {
    if (window.wkAudio && typeof window.wkAudio.setScreen === 'function') {
        window.wkAudio.setScreen(screenName, opts);
    }
}

const yourTurn = { play: () => sfxPlay('yourTurn') };
const clockSound = { play: () => sfxPlay('clock'), stop: () => { sfxStop('clock'); sfxStop('tick'); } };
const correctSfx = { play: () => sfxPlay('correct') };
const gameOver = { play: () => sfxPlay('gameOver') };
const clickSfx = { play: () => sfxPlay('click') };
const timerStart = { play: () => sfxPlay('timerStart') };
const hintSfx = { play: () => sfxPlay('hint') };

let activePopTimers = new Map();
let lastTickPhase = '';
let lastTickSecond = -1;
let playedClockWarn = false;
let activeRoomLanguage = 'kurdish';
let isActiveGuesser = false;

function normalizeClientAnswerLanguage(lang) {
    if (typeof lang === 'string' && lang.trim().toLowerCase() === 'english') {
        return 'english';
    }
    return 'kurdish';
}

function syncAnswerInputMode() {
    const input = document.querySelector('#sendMessage > input');
    if (!input) return;

    if (isActiveGuesser) {
        input.setAttribute('dir', 'auto');
        input.removeAttribute('lang');
        input.placeholder = gtr(
            'chat_placeholder_guess_bilingual',
            {},
            'وەڵام بە کوردی یان ئینگلیزی بنووسە...',
        );
    } else {
        input.removeAttribute('dir');
        input.removeAttribute('lang');
        input.placeholder = gtr('chat_placeholder_chat', {}, 'مەزندەکەت لێرە بنووسە...');
    }
}

function syncActiveRoomLanguage(lang) {
    if (lang !== undefined && lang !== null) {
        activeRoomLanguage = normalizeClientAnswerLanguage(lang);
    } else if (typeof language === 'string') {
        activeRoomLanguage = normalizeClientAnswerLanguage(language);
    }
    syncAnswerInputMode();
}

document.querySelectorAll('#gameZone button, #gameEnded button').forEach((button) => {
    button.addEventListener('mousedown', () => clickSfx.play());
});

/* ── Safe helpers ──────────────────────────────────────────────────────── */
function rankClass(i) {
    if (i === 0) return 'rank-gold';
    if (i === 1) return 'rank-silver';
    if (i === 2) return 'rank-bronze';
    return '';
}

function setTimerDisplay(timeLeft, phase) {
    const clockEl = document.querySelector('#clock');
    const timerCircle = document.querySelector('#timerCircle') || document.querySelector('.timer-circle');
    const secs = Math.max(0, Number(timeLeft) || 0);

    if (clockEl) clockEl.textContent = String(secs);
    if (!timerCircle) return;

    timerCircle.classList.remove('timer-danger', 'timer-choosing', 'timer-results');

    if (phase === 'choosing') {
        timerCircle.classList.add('timer-choosing');
        if (secs <= 5 && secs > 0) {
            timerCircle.classList.add('timer-danger');
            if (secs !== lastTickSecond || phase !== lastTickPhase) {
                sfxPlay('tick', { rate: secs <= 2 ? 1.15 : 0.96 });
            }
        }
    } else if (phase === 'roundEnd') {
        timerCircle.classList.add('timer-results');
        clockSound.stop();
    } else if (phase === 'drawing') {
        if (secs <= 10 && secs > 0) {
            timerCircle.classList.add('timer-danger');
            if (secs !== lastTickSecond || phase !== lastTickPhase) {
                const tickRate = secs <= 3 ? 1.18 : (secs <= 5 ? 1.08 : 1.0);
                sfxPlay('tick', { rate: tickRate });
            }
            if (!playedClockWarn) {
                playedClockWarn = true;
            }
        } else if (secs === 0) {
            clockSound.stop();
        }
    }

    lastTickSecond = secs;

    if (phase !== lastTickPhase) {
        lastTickPhase = phase;
        if (phase !== 'drawing') {
            playedClockWarn = false;
            clockSound.stop();
        }
    }
}

function setRoundDisplay(current, total) {
    const el = document.querySelector('#roundDisplay');
    if (el) el.textContent = `خولی ${current} لە ${total}`;
}

function setWordHeader(label, contentText, { isMasked = false, subNote = '' } = {}) {
    const guessLabel = document.querySelector('#guessLabel');
    if (guessLabel) guessLabel.textContent = label;

    const wordDiv = document.querySelector('#wordDiv');
    if (!wordDiv) return;
    wordDiv.innerHTML = '';

    const p = document.createElement('p');
    p.textContent = contentText;
    p.classList.add('lead', 'fw-bold', 'mb-0');
    if (isMasked) {
        p.classList.add('masked-word-text');
    }
    wordDiv.append(p);

    if (subNote) {
        const note = document.createElement('span');
        note.className = 'word-sub-note';
        note.textContent = subNote;
        wordDiv.append(note);
    }
}

function hideRoundEndOverlay() {
    const overlay = document.querySelector('#roundEndOverlay');
    if (overlay) overlay.classList.add('d-none');
}

function showTools(visible) {
    const toolsEl = document.querySelector('#tools');
    if (!toolsEl) return;
    toolsEl.classList.toggle('d-none', !visible);
}

/* ── Live Scoreboard (DOM-reusing, zero avatar flicker) ────────────────── */
function renderScoreboard(players, scorePop = null) {
    const container = document.querySelector('.players');
    if (!container || !Array.isArray(players)) return;

    const existingRows = new Map();
    container.querySelectorAll('.player-row').forEach((row) => {
        if (row.dataset.playerId) {
            existingRows.set(row.dataset.playerId, row);
        }
    });

    const seenIds = new Set();
    const frag = document.createDocumentFragment();

    players.forEach((player, index) => {
        seenIds.add(player.id);
        let row = existingRows.get(player.id);
        let refs;

        if (!row) {
            row = document.createElement('div');
            row.className = 'player-row';
            row.id = `skribblr-${player.id}`;
            row.dataset.playerId = player.id;

            const rank = document.createElement('span');
            rank.className = 'player-rank';

            const img = document.createElement('img');
            img.className = 'player-avatar';
            img.referrerPolicy = 'no-referrer';

            const nameWrap = document.createElement('div');
            nameWrap.className = 'player-name-wrap';

            const name = document.createElement('span');
            name.className = 'player-name';

            const badge = document.createElement('span');
            badge.className = 'd-none';
            nameWrap.append(name, badge);

            const scoreWrap = document.createElement('div');
            scoreWrap.className = 'player-score-wrap';

            const score = document.createElement('span');
            score.className = 'player-score';

            const delta = document.createElement('span');
            delta.className = 'score-delta d-none';

            scoreWrap.append(score, delta);
            row.append(rank, img, nameWrap, scoreWrap);

            refs = { rank, img, name, badge, score, delta };
            row._wkRefs = refs;
        } else {
            refs = row._wkRefs || {
                rank: row.querySelector('.player-rank'),
                img: row.querySelector('.player-avatar'),
                name: row.querySelector('.player-name'),
                badge: row.querySelector('.player-name-wrap > span:nth-child(2)'),
                score: row.querySelector('.player-score'),
                delta: row.querySelector('.score-delta'),
            };
            row._wkRefs = refs;
        }

        row.classList.toggle('correct', Boolean(player.hasGuessed));
        row.classList.toggle('is-drawer', Boolean(player.isDrawer));
        row.classList.toggle('is-me', player.id === socket.id);

        if (refs.rank) {
            const nextRankClass = `player-rank ${rankClass(index)}`.trim();
            if (refs.rank.className !== nextRankClass) refs.rank.className = nextRankClass;
            const rankTxt = `#${player.rank || index + 1}`;
            if (refs.rank.textContent !== rankTxt) refs.rank.textContent = rankTxt;
        }

        if (refs.img) {
            if (player.avatar && refs.img.getAttribute('src') !== player.avatar) {
                refs.img.src = player.avatar;
            }
            if (refs.img.alt !== player.name) refs.img.alt = player.name || '';
            if (player.id === socket.id && refs.img.dataset.wkAvatarBind !== '1') {
                refs.img.dataset.wkAvatarBind = '1';
                refs.img.style.cursor = 'pointer';
                refs.img.addEventListener('click', () => {
                    if (typeof window.openAvatarModal === 'function') {
                        window.openAvatarModal({ returnModalId: '' });
                    }
                });
            }
        }

        if (refs.name) {
            const nameTxt = player.id === socket.id ? `${player.name} (تۆ)` : player.name;
            if (refs.name.textContent !== nameTxt) refs.name.textContent = nameTxt;
        }

        if (refs.badge) {
            if (player.isDrawer) {
                refs.badge.className = 'player-drawing-icon';
                refs.badge.textContent = '✏️';
                refs.badge.title = 'وێنەکێش';
            } else if (player.isFirstGuesser) {
                refs.badge.className = 'player-first-icon';
                refs.badge.textContent = '⚡';
                refs.badge.title = 'یەکەم کەس دۆزییەوە';
            } else {
                refs.badge.className = 'd-none';
                refs.badge.textContent = '';
            }
        }

        if (refs.score) {
            const scoreTxt = `${player.score}`;
            if (refs.score.textContent !== scoreTxt) refs.score.textContent = scoreTxt;
        }

        const hasTurnGain = (player.hasGuessed || player.isDrawer) && player.turnPoints > 0;
        const isFreshPop = scorePop && scorePop.playerID === player.id && scorePop.points > 0;

        if (refs.delta) {
            if (hasTurnGain || isFreshPop) {
                const pts = isFreshPop ? scorePop.points : player.turnPoints;
                refs.delta.classList.remove('d-none');
                refs.delta.textContent = `+${pts}`;
                if (isFreshPop) {
                    refs.delta.classList.remove('score-delta-pop');
                    // Restart pop animation cleanly only on the scorer
                    void refs.delta.offsetWidth;
                    refs.delta.classList.add('score-delta-pop');
                    refs.delta.dataset.popActive = '1';
                    clearTimeout(activePopTimers.get(player.id));
                    activePopTimers.set(player.id, setTimeout(() => {
                        const liveDelta = document.querySelector(`#skribblr-${player.id} .score-delta`);
                        if (liveDelta) {
                            delete liveDelta.dataset.popActive;
                            liveDelta.classList.remove('score-delta-pop');
                        }
                    }, 4000));
                }
            } else {
                refs.delta.classList.add('d-none');
                refs.delta.classList.remove('score-delta-pop');
                delete refs.delta.dataset.popActive;
            }
        }

        frag.appendChild(row);
    });

    existingRows.forEach((row, id) => {
        if (!seenIds.has(id)) {
            clearTimeout(activePopTimers.get(id));
            activePopTimers.delete(id);
            row.remove();
        }
    });

    container.appendChild(frag);
}

/* ── Chat messages (bounded history & rAF batched scroll) ──────────────── */
const MAX_CHAT_MESSAGES = 120;
let chatScrollRaf = 0;

function scheduleChatScroll(messagesEl) {
    if (chatScrollRaf) return;
    chatScrollRaf = requestAnimationFrame(() => {
        chatScrollRaf = 0;
        if (messagesEl) {
            messagesEl.scrollTop = messagesEl.scrollHeight;
        }
    });
}

function appendMessage(
    { name = '', message = '', id = '' },
    {
        correctGuess = false,
        closeGuess = false,
        systemMsg = false,
        systemNotice = false,
        isSelfCorrect = false,
    } = {},
) {
    const messages = document.querySelector('.messages');
    if (!messages || !message) return;

    const p = document.createElement('p');
    p.classList.add('p-2', 'mb-0');

    if (name !== '') {
        const span = document.createElement('span');
        span.textContent = `${name}: `;
        span.classList.add('fw-bold');
        p.append(span);
    }

    if (closeGuess) p.classList.add('close');
    if (systemMsg) p.classList.add('system-msg');
    if (systemNotice) p.classList.add('system-notice');
    if (correctGuess) {
        const playerEl = id ? document.getElementById(`skribblr-${id}`) : null;
        if (playerEl) playerEl.classList.add('correct');
        p.classList.add('correct');
    }

    p.append(document.createTextNode(String(message)));
    messages.appendChild(p);

    while (messages.childElementCount > MAX_CHAT_MESSAGES) {
        messages.firstElementChild.remove();
    }
    scheduleChatScroll(messages);

    if (isSelfCorrect) {
        correctSfx.play();
        if (typeof window.wkVibrate === 'function') window.wkVibrate([15, 25, 22]);
    } else if (correctGuess) {
        sfxPlay('correctOther');
    }
}

/* ── Round-end results overlay (5 seconds) ─────────────────────────────── */
function renderRoundEndOverlay({ word, reason, results }) {
    const overlay = document.querySelector('#roundEndOverlay');
    if (!overlay) return;

    const revealedEl = document.querySelector('#revealedWord');
    if (revealedEl) revealedEl.textContent = word || '';

    const reasonMap = {
        timeUp: 'کات تەواو بوو!',
        allGuessed: 'هەموو یاریزانەکان وشەکەیان دۆزییەوە!',
        drawerLeft: 'وێنەکێش ژوورەکەی جێهێشت!',
    };
    const reasonEl = document.querySelector('#roundEndReason');
    if (reasonEl) reasonEl.textContent = reasonMap[reason] || 'نۆرە تەواو بوو!';

    const list = document.querySelector('#roundEndList');
    if (list) {
        list.innerHTML = '';
        (results || []).forEach((player, index) => {
            const row = document.createElement('div');
            row.className = 'round-end-row';
            if (player.isDrawer) row.classList.add('round-end-drawer');

            const rank = document.createElement('span');
            rank.className = `round-end-rank ${rankClass(index)}`;
            rank.textContent = `#${player.rank || index + 1}`;

            const avatar = document.createElement('img');
            avatar.className = 'round-end-avatar';
            avatar.src = player.avatar;
            avatar.alt = player.name;

            const name = document.createElement('span');
            name.className = 'round-end-name';
            let label = player.name;
            if (player.isDrawer) label += ' ✏️';
            else if (player.isFirstGuesser) label += ' ⚡';
            name.textContent = label;

            const total = document.createElement('span');
            total.className = 'round-end-total';
            total.textContent = `${player.totalScore} خاڵ`;

            const gained = document.createElement('span');
            const pts = Number(player.gained) || 0;
            gained.className = `round-end-gained ${pts > 0 ? 'positive' : 'zero'}`;
            gained.textContent = pts > 0 ? `+${pts}` : '0';

            row.append(rank, avatar, name, gained, total);
            list.append(row);
        });
    }

    overlay.classList.remove('d-none');
}

/* ── Localized copy helper for Results screen ──────────────────────────── */
let lastGameEndData = null;
let returnLobbyPending = false;
let returnLobbyTimer = null;
let winnerScoreRaf = null;

function gtr(key, vars = {}, fallback = '') {
    if (window.wkI18n && typeof window.wkI18n.t === 'function') {
        const res = window.wkI18n.t(key, vars);
        if (res && res !== key) return res;
    }
    let out = fallback || key;
    Object.keys(vars).forEach((k) => {
        out = out.replace(`{${k}}`, String(vars[k]));
    });
    return out;
}

function isReducedMotion() {
    if (window.wkPrefs && typeof window.wkPrefs.isReducedMotion === 'function') {
        return window.wkPrefs.isReducedMotion();
    }
    return typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function createResultsSvg(tag, attrs = {}) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs).forEach((k) => el.setAttribute(k, String(attrs[k])));
    return el;
}

function createRankMedalSvg(placeIndex) {
    const palettes = [
        { rim: '#B45309', top: '#FEF08A', mid: '#FACC15', bot: '#D97706', rib: '#DC2626', txt: '#713F12' },
        { rim: '#475569', top: '#F8FAFC', mid: '#CBD5E1', bot: '#94A3B8', rib: '#2563EB', txt: '#1E293B' },
        { rim: '#7C2D12', top: '#FFEDD5', mid: '#FB923C', bot: '#C2410C', rib: '#0D9488', txt: '#431407' },
    ];
    const p = palettes[placeIndex] || palettes[2];
    const gradId = `wkMedalG${placeIndex}`;
    const svg = createResultsSvg('svg', {
        viewBox: '0 0 32 36',
        width: '30',
        height: '34',
        fill: 'none',
        'aria-hidden': 'true',
        class: 'wkr-medal-svg',
    });
    const defs = createResultsSvg('defs');
    const grad = createResultsSvg('linearGradient', { id: gradId, x1: '6', y1: '10', x2: '26', y2: '32', gradientUnits: 'userSpaceOnUse' });
    grad.appendChild(createResultsSvg('stop', { offset: '0%', 'stop-color': p.top }));
    grad.appendChild(createResultsSvg('stop', { offset: '55%', 'stop-color': p.mid }));
    grad.appendChild(createResultsSvg('stop', { offset: '100%', 'stop-color': p.bot }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    // Ribbon tails
    svg.appendChild(createResultsSvg('path', { d: 'M9 2H15L16 12H11L9 2Z', fill: p.rib }));
    svg.appendChild(createResultsSvg('path', { d: 'M23 2H17L16 12H21L23 2Z', fill: p.rib, opacity: '0.84' }));
    // Disc
    svg.appendChild(createResultsSvg('circle', { cx: '16', cy: '21', r: '11.5', fill: `url(#${gradId})`, stroke: p.rim, 'stroke-width': '1.8' }));
    svg.appendChild(createResultsSvg('circle', { cx: '16', cy: '21', r: '8.5', stroke: 'rgba(255,255,255,0.55)', 'stroke-width': '1.1' }));
    // Rank numeral
    const txt = createResultsSvg('text', {
        x: '16',
        y: '25',
        'text-anchor': 'middle',
        fill: p.txt,
        'font-size': '11.5',
        'font-weight': '800',
        'font-family': 'Fredoka, system-ui, sans-serif',
    });
    txt.textContent = String(placeIndex + 1);
    svg.appendChild(txt);
    return svg;
}

function createHostCrownMiniSvg() {
    const svg = createResultsSvg('svg', {
        viewBox: '0 0 24 24',
        width: '14',
        height: '14',
        fill: 'currentColor',
        'aria-hidden': 'true',
        class: 'wkr-host-mini-crown',
    });
    svg.appendChild(createResultsSvg('path', {
        d: 'M3 18h18v-2H3v2zm0-4h18l1.2-8.4-5.4 4.2L12 4 7.2 9.8 1.8 5.6 3 14z',
    }));
    return svg;
}

function clearResultsConfetti() {
    const layer = document.getElementById('resultsConfetti');
    if (layer) layer.innerHTML = '';
}

function spawnResultsConfetti() {
    const layer = document.getElementById('resultsConfetti');
    if (!layer) return;
    layer.innerHTML = '';
    if (isReducedMotion()) return;

    const colors = ['#FACC15', '#38BDF8', '#4ADE80', '#FB7185', '#A78BFA', '#FDBA74', '#FFFFFF'];
    const pieceCount = window.innerWidth < 640 ? 20 : 32;
    const frag = document.createDocumentFragment();

    for (let i = 0; i < pieceCount; i += 1) {
        const piece = document.createElement('span');
        piece.className = `wkr-confetti-piece ${i % 4 === 0 ? 'is-dot' : (i % 3 === 0 ? 'is-diamond' : 'is-ribbon')}`;
        const leftPct = ((i / pieceCount) * 96) + (((i * 17) % 9) - 4);
        const delaySec = ((i * 0.13) % 2.4).toFixed(2);
        const durSec = (3.4 + ((i * 7) % 18) * 0.14).toFixed(2);
        const driftPx = (((i % 2 === 0 ? 1 : -1) * (18 + ((i * 11) % 34)))).toFixed(0);
        piece.style.setProperty('--wkr-x', `${Math.max(2, Math.min(98, leftPct)).toFixed(1)}%`);
        piece.style.setProperty('--wkr-c', colors[i % colors.length]);
        piece.style.setProperty('--wkr-delay', `${delaySec}s`);
        piece.style.setProperty('--wkr-dur', `${durSec}s`);
        piece.style.setProperty('--wkr-drift', `${driftPx}px`);
        frag.appendChild(piece);
    }
    layer.appendChild(frag);
}

function animateWinnerScore(el, targetScore, shouldAnimate) {
    if (!el) return;
    if (winnerScoreRaf) {
        cancelAnimationFrame(winnerScoreRaf);
        winnerScoreRaf = null;
    }
    const goal = Math.max(0, Math.round(Number(targetScore) || 0));
    if (!shouldAnimate || goal === 0 || isReducedMotion() || typeof requestAnimationFrame !== 'function') {
        el.textContent = String(goal);
        return;
    }
    const duration = 680;
    const startTime = performance.now();
    const tick = (now) => {
        const progress = Math.min(1, (now - startTime) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        el.textContent = String(Math.round(goal * eased));
        if (progress < 1) {
            winnerScoreRaf = requestAnimationFrame(tick);
        } else {
            winnerScoreRaf = null;
        }
    };
    el.textContent = '0';
    winnerScoreRaf = requestAnimationFrame(tick);
}

function setReturnLobbyButtonState(pending) {
    returnLobbyPending = Boolean(pending);
    if (returnLobbyTimer) {
        clearTimeout(returnLobbyTimer);
        returnLobbyTimer = null;
    }
    const btn = document.getElementById('returnToLobbyBtn');
    const label = document.getElementById('returnToLobbyLabel');
    if (btn) {
        btn.disabled = returnLobbyPending;
        btn.classList.toggle('is-loading', returnLobbyPending);
    }
    if (label) {
        const key = returnLobbyPending ? 'btn_returning_lobby' : 'btn_return_lobby';
        label.setAttribute('data-i18n', key);
        label.textContent = gtr(key, {}, returnLobbyPending ? 'دەگەڕێتەوە...' : 'گەڕانەوە بۆ لۆبی');
    }
}
window.clearReturnLobbyPending = () => setReturnLobbyButtonState(false);

function makeAvatarImgWithFallback(player, imgClass, fallbackClass) {
    const wrap = document.createDocumentFragment();
    const fallback = document.createElement('span');
    fallback.className = `${fallbackClass} d-none`;
    fallback.setAttribute('aria-hidden', 'true');
    fallback.textContent = (player.name || '?').trim().charAt(0).toUpperCase() || '?';

    const img = document.createElement('img');
    img.className = imgClass;
    img.src = player.avatar || '';
    img.alt = player.name || '';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
        img.classList.add('d-none');
        fallback.classList.remove('d-none');
    });
    if (!player.avatar) {
        img.classList.add('d-none');
        fallback.classList.remove('d-none');
    }

    wrap.append(img, fallback);
    return wrap;
}

function renderResultsLeaderboardAndStatus(data, { animate = false } = {}) {
    const standings = Array.isArray(data.standings) ? data.standings : [];
    const connectedSet = Array.isArray(data.connectedIds) ? new Set(data.connectedIds) : null;
    const inLobbySet = Array.isArray(data.inLobbyIds) ? new Set(data.inLobbyIds) : new Set();
    const ownerId = data.ownerId || '';
    const maxScore = standings.length > 0 ? Math.max(1, Number(standings[0].score) || 0) : 1;
    const ptsUnit = gtr('results_pts_unit', {}, 'خاڵ');
    const youTxt = gtr('results_you', {}, 'تۆ');
    const inLobbyTxt = gtr('results_in_lobby', {}, 'لە لۆبیدایە');
    const leftTxt = gtr('results_left', {}, 'دەرچوو');

    const metaEl = document.getElementById('resultsMetaLine');
    if (metaEl) {
        const parts = [gtr('results_players_count', { n: standings.length }, `${standings.length} یاریزان`)];
        if (data.rounds) {
            parts.push(gtr('results_rounds_count', { n: data.rounds }, `${data.rounds} خول`));
        }
        metaEl.textContent = parts.join(' · ');
    }

    const listEl = document.getElementById('resultsLeaderboardList');
    if (listEl) {
        listEl.innerHTML = '';
        standings.forEach((player, idx) => {
            const rankNum = Number(player.rank) || (idx + 1);
            const row = document.createElement('div');
            row.className = 'wkr-row';
            row.setAttribute('role', 'listitem');
            if (idx === 0) row.classList.add('is-gold');
            else if (idx === 1) row.classList.add('is-silver');
            else if (idx === 2) row.classList.add('is-bronze');
            if (player.id === socket.id) row.classList.add('is-me');

            const isConnected = connectedSet ? connectedSet.has(player.id) : true;
            const isBackInLobby = isConnected && inLobbySet.has(player.id);
            if (!isConnected) row.classList.add('is-departed');
            else if (isBackInLobby) row.classList.add('is-in-lobby');

            if (animate) {
                row.classList.add('wkr-row-enter');
                row.style.setProperty('--wkr-row-delay', `${Math.min(idx * 55, 440)}ms`);
            }

            // Rank / Medal column
            const rankSlot = document.createElement('div');
            rankSlot.className = 'wkr-row-rank';
            if (idx < 3) {
                rankSlot.appendChild(createRankMedalSvg(idx));
            } else {
                const num = document.createElement('span');
                num.className = 'wkr-rank-num';
                num.setAttribute('dir', 'ltr');
                num.textContent = `#${rankNum}`;
                rankSlot.appendChild(num);
            }

            // Avatar ring
            const avatarWrap = document.createElement('div');
            avatarWrap.className = 'wkr-row-avatar';
            avatarWrap.appendChild(makeAvatarImgWithFallback(player, 'wkr-row-img', 'wkr-row-fallback'));

            // Name + inline quiet metadata + subtle proportional score bar
            const info = document.createElement('div');
            info.className = 'wkr-row-info';

            const nameLine = document.createElement('div');
            nameLine.className = 'wkr-row-nameline';

            const nameEl = document.createElement('span');
            nameEl.className = 'wkr-row-name';
            nameEl.textContent = player.name || '—';
            nameEl.title = player.name || '';
            nameLine.appendChild(nameEl);

            if (player.id === ownerId || (!ownerId && player.isOwner)) {
                const crownWrap = document.createElement('span');
                crownWrap.className = 'wkr-row-crown';
                crownWrap.title = gtr('lobby_role_host', {}, 'خاوەن');
                crownWrap.appendChild(createHostCrownMiniSvg());
                nameLine.appendChild(crownWrap);
            }

            const notes = [];
            if (player.id === socket.id) notes.push(youTxt);
            if (!isConnected) notes.push(leftTxt);
            else if (isBackInLobby) notes.push(inLobbyTxt);

            if (notes.length > 0) {
                const sub = document.createElement('span');
                sub.className = 'wkr-row-sub';
                sub.textContent = notes.join(' · ');
                nameLine.appendChild(sub);
            }

            const barTrack = document.createElement('div');
            barTrack.className = 'wkr-score-track';
            barTrack.setAttribute('aria-hidden', 'true');
            const barFill = document.createElement('div');
            barFill.className = 'wkr-score-fill';
            const scoreVal = Math.max(0, Number(player.score) || 0);
            const ratio = scoreVal > 0 ? Math.max(0.06, Math.min(1, scoreVal / maxScore)) : 0;
            barFill.style.setProperty('--wkr-ratio', ratio.toFixed(3));
            barTrack.appendChild(barFill);

            info.append(nameLine, barTrack);

            // Tabular score column
            const scoreWrap = document.createElement('div');
            scoreWrap.className = 'wkr-row-score';
            const scoreNum = document.createElement('span');
            scoreNum.className = 'wkr-row-score-num';
            scoreNum.setAttribute('dir', 'ltr');
            scoreNum.textContent = String(scoreVal);
            const scoreUnit = document.createElement('span');
            scoreUnit.className = 'wkr-row-score-unit';
            scoreUnit.textContent = ptsUnit;
            scoreWrap.append(scoreNum, scoreUnit);

            row.append(rankSlot, avatarWrap, info, scoreWrap);
            listEl.appendChild(row);
        });
    }

    // Bottom action bar live lobby return progress
    const totalConnected = typeof data.playerCount === 'number'
        ? data.playerCount
        : (connectedSet ? connectedSet.size : standings.length);
    const backCount = typeof data.inLobbyCount === 'number'
        ? data.inLobbyCount
        : inLobbySet.size;
    const progressEl = document.getElementById('resultsLobbyProgress');
    if (progressEl) {
        progressEl.textContent = gtr(
            'results_lobby_progress',
            { inLobby: Math.min(backCount, totalConnected), total: Math.max(1, totalConnected) },
            `${backCount} لە ${totalConnected} لە لۆبیدان`,
        );
    }
}

/* ── Top 3 Podium & Redesigned Game Results Screen ─────────────────────── */
function renderGameEndScreen(payload = {}, { animate = true } = {}) {
    if (typeof window.setGameplayPerfMode === 'function') window.setGameplayPerfMode(false);
    clockSound.stop();
    playedClockWarn = false;
    hideRoundEndOverlay();
    showTools(false);
    if (typeof window.setCanvasReadOnly === 'function') window.setCanvasReadOnly(true);

    const standings = Array.isArray(payload.standings) ? payload.standings : [];
    const topThree = Array.isArray(payload.topThree) && payload.topThree.length > 0
        ? payload.topThree
        : standings.slice(0, 3);
    const roomID = payload.roomID || window.currentRoomID || '';
    if (roomID) window.currentRoomID = roomID;

    lastGameEndData = {
        roomID,
        reason: payload.reason || 'completed',
        rounds: payload.rounds || (lastGameEndData && lastGameEndData.rounds) || null,
        ownerId: payload.ownerId || (lastGameEndData && lastGameEndData.ownerId) || '',
        isPublic: payload.isPublic !== undefined ? Boolean(payload.isPublic) : false,
        standings,
        topThree,
        connectedIds: Array.isArray(payload.connectedIds) ? payload.connectedIds : standings.map((p) => p.id),
        inLobbyIds: Array.isArray(payload.inLobbyIds) ? payload.inLobbyIds : [],
        inLobbyCount: typeof payload.inLobbyCount === 'number' ? payload.inLobbyCount : 0,
        playerCount: typeof payload.playerCount === 'number' ? payload.playerCount : standings.length,
        canPlayAgain: Boolean(payload.canPlayAgain),
    };

    const landingEl = document.querySelector('#landing');
    if (landingEl) landingEl.classList.add('d-none');
    const settingsEl = document.querySelector('#settings');
    if (settingsEl) settingsEl.classList.add('d-none');
    const gameZoneEl = document.querySelector('#gameZone');
    if (gameZoneEl) gameZoneEl.classList.add('d-none');

    // Header Room Code shortcut
    const codeBtn = document.getElementById('resultsRoomCodeBtn');
    const codeEl = document.getElementById('gameEndRoomCode');
    if (codeBtn && codeEl) {
        if (roomID) {
            codeEl.textContent = roomID;
            codeBtn.classList.remove('d-none');
        } else {
            codeBtn.classList.add('d-none');
        }
    }

    const isEarlyEnd = lastGameEndData.reason === 'notEnoughPlayers';
    const heroCard = document.getElementById('resultsHeroCard');
    if (heroCard) heroCard.classList.toggle('is-early-end', isEarlyEnd);

    const reasonEl = document.querySelector('#gameEndReason');
    if (reasonEl) {
        const rKey = isEarlyEnd ? 'results_reason_early' : 'results_reason_completed';
        reasonEl.setAttribute('data-i18n', rKey);
        reasonEl.textContent = gtr(
            rKey,
            {},
            isEarlyEnd
                ? 'یارییەکە کۆتایی هات چونکە کەمتر لە ٢ یاریزان مایەوە.'
                : 'هەموو خولەکان تەواو بوون! دەستخۆش لە هەمووان.',
        );
    }

    // Winner Hero Section
    const winner = standings[0] || topThree[0] || null;
    const topScore = winner ? (Number(winner.score) || 0) : 0;
    const coWinners = (winner && topScore > 0)
        ? standings.filter((p) => (Number(p.score) || 0) === topScore)
        : (winner ? [winner] : []);
    const isTie = !isEarlyEnd && coWinners.length > 1;

    const kickerEl = document.getElementById('resultsWinnerKicker');
    if (kickerEl) {
        const kKey = isEarlyEnd ? 'results_early_label' : (isTie ? 'results_tie_label' : 'results_winner_label');
        kickerEl.setAttribute('data-i18n', kKey);
        kickerEl.textContent = gtr(kKey, {}, isEarlyEnd ? 'کۆتایی یاری' : (isTie ? 'یەکسانبوون لە پلەی یەکەم' : 'براوەی یاری'));
    }

    const avatarWrap = document.getElementById('resultsChampionAvatarWrap');
    const winnerImg = document.getElementById('resultsWinnerAvatar');
    const winnerFallback = document.getElementById('resultsWinnerFallback');
    const winnerNameEl = document.getElementById('resultsWinnerName');
    const winnerScoreEl = document.getElementById('resultsWinnerScore');

    if (winner) {
        if (avatarWrap) avatarWrap.classList.remove('d-none');
        if (winnerFallback) {
            winnerFallback.textContent = (winner.name || '?').trim().charAt(0).toUpperCase() || '?';
            winnerFallback.classList.add('d-none');
        }
        if (winnerImg) {
            winnerImg.onerror = () => {
                winnerImg.classList.add('d-none');
                if (winnerFallback) winnerFallback.classList.remove('d-none');
            };
            if (winner.avatar) {
                winnerImg.src = winner.avatar;
                winnerImg.alt = winner.name || '';
                winnerImg.classList.remove('d-none');
            } else {
                winnerImg.classList.add('d-none');
                if (winnerFallback) winnerFallback.classList.remove('d-none');
            }
        }
        if (winnerNameEl) {
            if (isTie) {
                winnerNameEl.textContent = coWinners.slice(0, 3).map((p) => p.name).join(' · ');
            } else {
                const isMe = winner.id === socket.id;
                const youLabel = gtr('results_you', {}, 'تۆ');
                winnerNameEl.textContent = isMe ? `${winner.name} (${youLabel})` : winner.name;
            }
        }
        animateWinnerScore(winnerScoreEl, topScore, animate);
    } else {
        if (avatarWrap) avatarWrap.classList.add('d-none');
        if (winnerNameEl) winnerNameEl.textContent = '—';
        if (winnerScoreEl) winnerScoreEl.textContent = '0';
    }

    // Stepped Top-3 Visual Podium (#2 · #1 · #3)
    const podiumGrid = document.querySelector('#podiumGrid');
    if (podiumGrid) {
        podiumGrid.innerHTML = '';
        const placeKeys = ['results_place_1', 'results_place_2', 'results_place_3'];
        const placeFallbacks = ['پلەی یەکەم', 'پلەی دووەم', 'پلەی سێیەم'];
        const stepClasses = ['is-first', 'is-second', 'is-third'];
        const winners = topThree.slice(0, 3);
        podiumGrid.classList.toggle('is-single', winners.length <= 1);
        podiumGrid.classList.toggle('is-duo', winners.length === 2);

        winners.forEach((player, i) => {
            const col = document.createElement('div');
            col.className = `wkr-podium-slot ${stepClasses[i] || ''}`;
            if (animate) {
                col.classList.add('wkr-slot-enter');
                const delays = [140, 260, 360];
                col.style.setProperty('--wkr-slot-delay', `${delays[i] || 200}ms`);
            }

            const pAvatar = document.createElement('div');
            pAvatar.className = 'wkr-podium-avatar';
            pAvatar.appendChild(makeAvatarImgWithFallback(player, 'wkr-podium-img', 'wkr-podium-fallback'));

            const pName = document.createElement('div');
            pName.className = 'wkr-podium-name';
            pName.textContent = player.name || '—';
            pName.title = player.name || '';

            const pScore = document.createElement('div');
            pScore.className = 'wkr-podium-score';
            pScore.setAttribute('dir', 'ltr');
            pScore.textContent = String(Number(player.score) || 0);

            const step = document.createElement('div');
            step.className = 'wkr-podium-step';
            const stepNum = document.createElement('span');
            stepNum.className = 'wkr-step-rank';
            stepNum.setAttribute('dir', 'ltr');
            stepNum.textContent = String(i + 1);
            const stepLabel = document.createElement('span');
            stepLabel.className = 'wkr-step-label';
            stepLabel.textContent = gtr(placeKeys[i], {}, placeFallbacks[i]);
            step.append(stepNum, stepLabel);

            col.append(pAvatar, pName, pScore, step);
            podiumGrid.appendChild(col);
        });
    }

    renderResultsLeaderboardAndStatus(lastGameEndData, { animate });
    setReturnLobbyButtonState(false);

    if (window.wkAudio && typeof window.wkAudio.syncUI === 'function') {
        window.wkAudio.syncUI();
    }

    const gameEndedEl = document.querySelector('#gameEnded');
    if (gameEndedEl) {
        const wasHidden = gameEndedEl.classList.contains('d-none');
        gameEndedEl.classList.remove('d-none');
        if (wasHidden) gameEndedEl.scrollTop = 0;
        if (animate && !isEarlyEnd && standings.length > 0) {
            spawnResultsConfetti();
        } else if (isEarlyEnd) {
            clearResultsConfetti();
        }
    }
}

/* ── Reset game-zone transient UI before every new game / rematch ──────── */
function resetClientGameZoneState() {
    clockSound.stop();
    playedClockWarn = false;
    lastTickPhase = '';
    lastTickSecond = -1;
    if (chatScrollRaf) {
        cancelAnimationFrame(chatScrollRaf);
        chatScrollRaf = 0;
    }
    hideRoundEndOverlay();
    showTools(false);
    clearResultsConfetti();
    setReturnLobbyButtonState(false);
    lastGameEndData = null;

    if (typeof window.setCanvasReadOnly === 'function') window.setCanvasReadOnly(true);
    if (typeof window.clearGameCanvas === 'function') window.clearGameCanvas();

    const messages = document.querySelector('.messages');
    if (messages) messages.innerHTML = '';

    activePopTimers.forEach((t) => clearTimeout(t));
    activePopTimers.clear();

    const gameEndedEl = document.querySelector('#gameEnded');
    if (gameEndedEl) gameEndedEl.classList.add('d-none');

    isActiveGuesser = false;
    syncAnswerInputMode();
    setWordHeader('هەڵبژاردنی وشە', 'ئامادەبە...');
}
window.resetClientGameZoneState = resetClientGameZoneState;

/* ── Callback when settings.js opens gameZone on startGame ─────────────── */
window.onGameStarted = function onGameStarted({ roomID, players, round, language: roomLang } = {}) {
    resetClientGameZoneState();
    syncActiveRoomLanguage(roomLang !== undefined ? roomLang : language);
    if (roomID && typeof window.updateLiveRoomBadge === 'function') {
        window.updateLiveRoomBadge(roomID);
    }
    if (round) setRoundDisplay(round.current, round.total);
    if (Array.isArray(players)) renderScoreboard(players);
};

/* ── Word selection ────────────────────────────────────────────────────── */
function submitWordChoice(word, allButtons) {
    allButtons.forEach((btn) => { btn.disabled = true; });
    socket.emit('chooseWord', { word });
}

/* ════════════════════════════════════════════════════════════════════════
   Socket events
   ════════════════════════════════════════════════════════════════════════ */
socket.on('updateScoreboard', ({ players, scorePop }) => {
    renderScoreboard(players, scorePop);
});

socket.on('getPlayers', (players) => {
    renderScoreboard(players);
});

socket.on('updateRound', ({ current, total }) => {
    setRoundDisplay(current, total);
});

socket.on('timerTick', ({ timeLeft, phase }) => {
    setTimerDisplay(timeLeft, phase);
});

socket.on('startTimer', ({ time }) => {
    playedClockWarn = false;
    setTimerDisplay(Math.round((time || 80000) / 1000), 'drawing');
    timerStart.play();
});

socket.on('choosing', ({ name, language: roomLang }) => {
    isActiveGuesser = false;
    syncActiveRoomLanguage(roomLang);
    hideRoundEndOverlay();
    showTools(false);
    if (typeof window.setCanvasReadOnly === 'function') window.setCanvasReadOnly(true);
    setWordHeader('هەڵبژاردنی وشە', `${name} خەریکە وشەیەک هەڵدەبژێرێت...`);
});

socket.on('chooseWord', (payload) => {
    const words = Array.isArray(payload) ? payload : (payload && payload.words) || [];
    isActiveGuesser = false;
    if (payload && payload.language) syncActiveRoomLanguage(payload.language);
    else syncAnswerInputMode();
    hideRoundEndOverlay();
    showTools(false);
    if (typeof window.setCanvasReadOnly === 'function') window.setCanvasReadOnly(true);

    const guessLabel = document.querySelector('#guessLabel');
    if (guessLabel) guessLabel.textContent = 'نۆرەی تۆیە • وشەیەک هەڵبژێرە';

    const pastelColors = ['#fef9c3', '#d1fae5', '#dbeafe'];
    const wordDiv = document.querySelector('#wordDiv');
    if (!wordDiv) return;
    wordDiv.innerHTML = '';

    const btns = [];
    words.forEach((word, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'word-choice-card';
        btn.style.backgroundColor = pastelColors[i % pastelColors.length];
        btn.textContent = word;
        btn.addEventListener('click', () => {
            clickSfx.play();
            submitWordChoice(word, btns);
        });
        btns.push(btn);
    });

    wordDiv.append(...btns);
    yourTurn.play();
    if (typeof window.wkVibrate === 'function') window.wkVibrate([18, 35, 18]);
});

socket.on('wordSelected', ({ word, autoPicked, language: roomLang }) => {
    isActiveGuesser = false;
    syncActiveRoomLanguage(roomLang);
    hideRoundEndOverlay();
    if (typeof window.setCanvasReadOnly === 'function') window.setCanvasReadOnly(false);
    showTools(true);
    setWordHeader(
        'ئەمە بکێشە',
        word,
        { subNote: autoPicked ? '(بە شێوەی خۆکار هەڵبژێردرا)' : '' },
    );
});

socket.on('hideWord', ({ word, language: roomLang }) => {
    isActiveGuesser = true;
    syncActiveRoomLanguage(roomLang);
    hideRoundEndOverlay();
    showTools(false);
    if (typeof window.setCanvasReadOnly === 'function') window.setCanvasReadOnly(true);
    setWordHeader('ئەمە بدۆزەرەوە', word, { isMasked: true });
});

socket.on('hintUpdate', ({ word }) => {
    const wordP = document.querySelector('#wordDiv > p');
    if (wordP) {
        wordP.textContent = word;
        wordP.classList.add('masked-word-text');
        hintSfx.play();
        if (typeof animateCSS === 'function') animateCSS(wordP, 'tada', false);
    }
});

socket.on('roundEnd', (data) => {
    isActiveGuesser = false;
    syncAnswerInputMode();
    clockSound.stop();
    playedClockWarn = false;
    showTools(false);
    if (typeof window.setCanvasReadOnly === 'function') window.setCanvasReadOnly(true);
    renderRoundEndOverlay(data);
});

socket.on('endGame', (data) => {
    isActiveGuesser = false;
    syncAnswerInputMode();
    clockSound.stop();
    const completed = data && data.reason !== 'notEnoughPlayers' && Array.isArray(data.standings) && data.standings.length > 0;
    if (completed) {
        sfxPlay('win');
        if (typeof window.wkVibrate === 'function') window.wkVibrate([25, 45, 25, 45, 40]);
    } else {
        gameOver.play();
    }
    gameAudioScreen('results', { fadeInMs: 850, fadeOutMs: 450 });
    renderGameEndScreen(data);
});

socket.on('syncGameEnded', (data) => {
    clockSound.stop();
    gameAudioScreen('results', { fadeInMs: 700 });
    renderGameEndScreen(data);
});

socket.on('endGamePlayersUpdate', (update = {}) => {
    const gameEndedEl = document.querySelector('#gameEnded');
    if (!gameEndedEl || gameEndedEl.classList.contains('d-none')) return;

    if (!lastGameEndData) {
        renderGameEndScreen(update, { animate: false });
        return;
    }

    if (typeof update.playerCount === 'number') lastGameEndData.playerCount = update.playerCount;
    if (typeof update.inLobbyCount === 'number') lastGameEndData.inLobbyCount = update.inLobbyCount;
    if (typeof update.canPlayAgain === 'boolean') lastGameEndData.canPlayAgain = update.canPlayAgain;
    if (Array.isArray(update.connectedIds)) lastGameEndData.connectedIds = update.connectedIds;
    if (Array.isArray(update.inLobbyIds)) lastGameEndData.inLobbyIds = update.inLobbyIds;
    if (update.ownerId) lastGameEndData.ownerId = update.ownerId;
    if (Array.isArray(update.standings) && update.standings.length > 0) {
        const nextStandings = update.standings;
        const nextTopThree = Array.isArray(update.topThree) ? update.topThree : nextStandings.slice(0, 3);
        const profileChanged = nextStandings.some((p, i) => {
            const prev = lastGameEndData.standings[i];
            return !prev || prev.id !== p.id || prev.avatar !== p.avatar || prev.name !== p.name;
        });
        lastGameEndData.standings = nextStandings;
        lastGameEndData.topThree = nextTopThree;
        if (profileChanged) {
            renderGameEndScreen(lastGameEndData, { animate: false });
            return;
        }
    }

    renderResultsLeaderboardAndStatus(lastGameEndData, { animate: false });
});

socket.on('gameRestarted', ({ roomID, players, round }) => {
    resetClientGameZoneState();
    if (round) setRoundDisplay(round.current, round.total);
    if (Array.isArray(players)) renderScoreboard(players);

    sfxPlay('gameStart');
    if (typeof window.openGameZone === 'function') {
        window.openGameZone(roomID);
    }
});

/* ── Late joiner state synchronization ─────────────────────────────────── */
socket.on('syncGameState', (state) => {
    if (!state) return;

    resetClientGameZoneState();
    if (Array.isArray(state.strokes) && state.strokes.length > 0) {
        window.pendingStrokes = [...state.strokes];
    }

    sfxPlay('roomJoin');
    if (typeof window.openGameZone === 'function') {
        window.openGameZone(state.roomID, () => {
            if (typeof window.replayStrokes === 'function' && window.pendingStrokes.length > 0) {
                const queued = window.pendingStrokes.splice(0);
                window.replayStrokes(queued);
            }
        });
    }

    if (state.round) setRoundDisplay(state.round.current, state.round.total);
    if (Array.isArray(state.players)) renderScoreboard(state.players);
    setTimerDisplay(state.timeLeft, state.phase);
    showTools(false);
    if (typeof window.setCanvasReadOnly === 'function') window.setCanvasReadOnly(true);

    if (state.phase === 'choosing' && state.drawer) {
        isActiveGuesser = false;
        hideRoundEndOverlay();
        setWordHeader('هەڵبژاردنی وشە', `${state.drawer.name} خەریکە وشەیەک هەڵدەبژێرێت...`);
    } else if (state.phase === 'drawing') {
        const amDrawer = Boolean(state.drawer && state.drawer.id === socket.id);
        const mePlayer = Array.isArray(state.players) ? state.players.find((p) => p.id === socket.id) : null;
        isActiveGuesser = !amDrawer && !(mePlayer && mePlayer.hasGuessed);
        hideRoundEndOverlay();
        setWordHeader('ئەمە بدۆزەرەوە', state.maskedWord || '', { isMasked: true });
    } else if (state.phase === 'roundEnd' && state.roundEndData) {
        isActiveGuesser = false;
        renderRoundEndOverlay(state.roundEndData);
    }
    syncActiveRoomLanguage(state.language);

    appendMessage(
        { message: 'بەخێربێیت! بە 0 خاڵ هاتیتە ناو یارییەکە و لەم خولەدا نۆرەی وێنەکێشانت دەبێت.' },
        { systemMsg: true },
    );
});

socket.on('settingsUpdate', (data) => {
    if (typeof window.applyLobbySettingsUI === 'function') {
        window.applyLobbySettingsUI(data);
    }
    const roundsEl = document.querySelector('#rounds');
    const timeEl = document.querySelector('#time');
    const langEl = document.querySelector('#language');
    const hintsEl = document.querySelector('#hints');
    const wordCountEl = document.querySelector('#wordCount');

    if (roundsEl && data.rounds !== undefined) roundsEl.value = data.rounds;
    if (timeEl && data.time !== undefined) timeEl.value = data.time;
    if (langEl && data.language !== undefined) langEl.value = data.language;
    if (hintsEl && data.hints !== undefined) hintsEl.value = data.hints;
    if (wordCountEl && data.wordCount !== undefined) wordCountEl.value = data.wordCount;

    if (data.language) {
        // eslint-disable-next-line no-global-assign
        language = normalizeClientAnswerLanguage(data.language);
        syncActiveRoomLanguage(language);
    }
});

socket.on('message', (data) => {
    appendMessage(data);
    const myName = (window.my && window.my.name) ? window.my.name.trim() : '';
    if (data && data.message && data.name !== myName) {
        sfxPlay('chat');
    }
});
socket.on('closeGuess', (data) => {
    appendMessage(data, { closeGuess: true });
    sfxPlay('hint');
});
socket.on('correctGuess', (data) => {
    if (data && data.isSelf) {
        isActiveGuesser = false;
        syncAnswerInputMode();
    }
    appendMessage(data, {
        correctGuess: true,
        isSelfCorrect: Boolean(data && data.isSelf),
    });
});
socket.on('systemMessage', (data) => appendMessage(data, { systemMsg: true }));
socket.on('systemNotice', (data) => {
    if (data && data.code === 'wrongAnswerLanguage') {
        const expected = normalizeClientAnswerLanguage(data.expectedLanguage || activeRoomLanguage);
        const errKey = expected === 'english' ? 'err_answer_lang_en' : 'err_answer_lang_ku';
        appendMessage({ message: gtr(errKey, {}, data.message || '') }, { systemNotice: true });
        return;
    }
    appendMessage(data, { systemNotice: true });
});

/* ── Forms & buttons ───────────────────────────────────────────────────── */
const sendForm = document.querySelector('#sendMessage');
if (sendForm) {
    // eslint-disable-next-line func-names
    sendForm.addEventListener('submit', function (e) {
        e.preventDefault();
        const input = this.querySelector('input');
        if (!input) return;
        const message = input.value.trim();
        input.value = '';
        if (!message) return;

        socket.emit('message', { message });
    });
}

const returnToLobbyBtn = document.querySelector('#returnToLobbyBtn');
if (returnToLobbyBtn) {
    returnToLobbyBtn.addEventListener('click', () => {
        if (returnLobbyPending) return;
        clickSfx.play();
        setReturnLobbyButtonState(true);
        // Safety fallback in case a response packet is dropped
        returnLobbyTimer = setTimeout(() => {
            setReturnLobbyButtonState(false);
        }, 4000);
        socket.emit('returnToLobby');
    });
}

const resultsRoomCodeBtn = document.querySelector('#resultsRoomCodeBtn');
if (resultsRoomCodeBtn) {
    resultsRoomCodeBtn.addEventListener('click', async () => {
        clickSfx.play();
        const code = window.currentRoomID || (document.getElementById('gameEndRoomCode') || {}).textContent || '';
        if (!code || code === '------') return;
        if (typeof window.copyToClipboard === 'function') {
            await window.copyToClipboard(code);
        }
        resultsRoomCodeBtn.classList.add('is-copied');
        setTimeout(() => resultsRoomCodeBtn.classList.remove('is-copied'), 1200);
        if (typeof window.showToast === 'function') {
            window.showToast(gtr('toast_code_copied', {}, 'کۆدی ژوور کۆپی کرا!'), 'success');
        }
    });
}

const backHomeBtn = document.querySelector('#backHomeBtn');
if (backHomeBtn) {
    backHomeBtn.addEventListener('click', () => {
        clickSfx.play();
        clearResultsConfetti();
        setReturnLobbyButtonState(false);
        lastGameEndData = null;
        socket.emit('leaveRoom');
        if (typeof window.showMainMenu === 'function') {
            window.showMainMenu();
        } else {
            window.location.href = '/';
        }
    });
}

socket.on('roomError', () => {
    setReturnLobbyButtonState(false);
});

window.addEventListener('wk:langChanged', () => {
    syncAnswerInputMode();
    const gameEndedEl = document.getElementById('gameEnded');
    if (gameEndedEl && !gameEndedEl.classList.contains('d-none') && lastGameEndData) {
        renderGameEndScreen(lastGameEndData, { animate: false });
    }
});
