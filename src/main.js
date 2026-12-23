import {
    createGuestProfile,
    createHttpMultiplayerProbe,
    createMultiplayerAvailability,
    generateGuestNickname,
} from './vendor/gamekit/transport.js';
import { createSave, localStorageAdapter } from './vendor/gamekit/save.js';
import { registerPwa } from './vendor/gamekit/pwa.js';
import { VERSION } from './version.js';
import { MINE_PROTOCOL } from './online/network-settings.js';
import { createGameSession } from './game.js';
import { mountMenuArt } from './ui/menu-art.js';
import { createSound } from './ui/sound.js';
import { createToasts } from './ui/toast.js';
import { createRenderMetrics } from './render/metrics.js';
import { pickaxes } from './world/rules.js';

// Single-page shell: menu overlay + game canvas/HUD (index.html).
// Entry rules:
//   ?offline=1        start practice immediately (seed/perf params kept)
//   ?seed=<uint>      fixed offline seed for reproducible scenes
//   ?perf=1           render metrics overlay
//   ?relay=<origin>   multiplayer relay override, localhost only
// Online start is gated on the GameKit availability contract against the
// health URL in <meta name="pickaxe-multiplayer-health">: ready may join,
// incompatible shows an error (never a silent offline fallback), and
// unavailable suggests offline practice instead.
const params = new URLSearchParams(location.search);
const get = (id) => document.getElementById(id);
const menu = get('menu');
const gameRoot = get('game');
const startButton = get('start-online');
const startLabel = startButton.querySelector('.start-label');
const practiceButton = get('start-offline');
const retryButton = get('menu-retry');
const menuStatus = get('menu-status');
const nicknameInput = get('nickname');
const bestRecord = get('best-record');
const sound = createSound();
const { toast } = createToasts(get('toast-region'));
const metrics = params.get('perf') === '1' ? createRenderMetrics() : null;
const menuArt = mountMenuArt(get('mine-art'));

get('game-version').textContent = `v${VERSION}`;

const seedParam = params.get('seed');
const seed =
    seedParam !== null && /^\d+$/.test(seedParam)
        ? Number(seedParam) >>> 0
        : crypto.getRandomValues(new Uint32Array(1))[0];

// --- Guest profile ---------------------------------------------------------
const guestProfile = createGuestProfile({ gameCode: 'bloom-pickaxe', locale: 'ko' });
let guest = guestProfile.get();
nicknameInput.value = guest.nickname;
nicknameInput.placeholder = guest.nickname;

function commitNickname() {
    const value = nicknameInput.value.trim();
    try {
        guest = guestProfile.setNickname(value);
    } catch {
        // Invalid characters or over-length: keep the previous profile and
        // tell the player instead of silently renaming them.
        nicknameInput.value = guest.nickname;
        menuStatus.textContent = '이름은 16자 이내의 글자·숫자·공백·-·_ 만 쓸 수 있어요.';
        nicknameInput.focus({ preventScroll: true });
        return false;
    }
    nicknameInput.value = guest.nickname;
    return true;
}

get('nickname-shuffle').addEventListener('click', () => {
    nicknameInput.value = generateGuestNickname({ locale: 'ko' });
    sound.unlock();
    sound.playUi();
    nicknameInput.focus({ preventScroll: true });
    nicknameInput.select();
});
nicknameInput.addEventListener('change', commitNickname);

// --- Best record (GameKit save over localStorage) --------------------------
const records = createSave({
    adapter: localStorageAdapter({ prefix: 'bloom-pickaxe:' }),
    key: 'records',
    version: 1,
    create: () => ({ bestLevel: 0, bestBreaks: 0, expeditionCompleted: false, plays: 0 }),
    validate(data) {
        if (
            !Number.isSafeInteger(data.bestLevel) ||
            data.bestLevel < 0 ||
            !Number.isSafeInteger(data.bestBreaks) ||
            data.bestBreaks < 0 ||
            typeof data.expeditionCompleted !== 'boolean' ||
            !Number.isSafeInteger(data.plays) ||
            data.plays < 0
        )
            throw new Error('invalid records');
    },
});
let recordData = null;
function showBestRecord() {
    if (!recordData || (recordData.bestLevel === 0 && recordData.bestBreaks === 0)) {
        bestRecord.hidden = true;
        return;
    }
    const tool = pickaxes[Math.min(recordData.bestLevel, pickaxes.length - 1)].name;
    bestRecord.hidden = false;
    bestRecord.textContent =
        `최고 기록 · ${tool} · 파쇄 ${recordData.bestBreaks}개` +
        (recordData.expeditionCompleted ? ' · 대광맥 원정 완주 🏆' : '');
}
records
    .load()
    .then((data) => {
        recordData = data;
        showBestRecord();
    })
    .catch(() => {
        // Unreadable save is preserved untouched; the menu just omits it.
        recordData = null;
    });

let progressSaveTimer = null;
function onProgress({ level, breaks, expeditionCompleted }) {
    if (!recordData) return;
    const improved =
        level > recordData.bestLevel ||
        breaks > recordData.bestBreaks ||
        (expeditionCompleted && !recordData.expeditionCompleted);
    if (!improved) return;
    recordData = {
        ...recordData,
        bestLevel: Math.max(recordData.bestLevel, level),
        bestBreaks: Math.max(recordData.bestBreaks, breaks),
        expeditionCompleted: recordData.expeditionCompleted || expeditionCompleted,
    };
    showBestRecord();
    clearTimeout(progressSaveTimer);
    progressSaveTimer = setTimeout(() => {
        const snapshot = recordData;
        records
            .update((data) => {
                data.bestLevel = Math.max(data.bestLevel, snapshot.bestLevel);
                data.bestBreaks = Math.max(data.bestBreaks, snapshot.bestBreaks);
                data.expeditionCompleted = data.expeditionCompleted || snapshot.expeditionCompleted;
            })
            .catch(() => {});
    }, 800);
}

// --- Relay endpoints ---------------------------------------------------------
function isLocalhost(hostname) {
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

// The relay override exists for local development only; a shared link
// must never be able to point production players at another server.
function relayOverride() {
    const relay = params.get('relay');
    if (!relay || !isLocalhost(location.hostname)) return null;
    try {
        const override = new URL(relay, location.href);
        if (override.protocol === 'ws:' || override.protocol === 'wss:')
            override.protocol = override.protocol === 'wss:' ? 'https:' : 'http:';
        if (override.protocol !== 'http:' && override.protocol !== 'https:') return null;
        if (override.pathname === '/' || override.pathname === '/multiplayer')
            override.pathname = '/health';
        override.search = '';
        override.hash = '';
        return override;
    } catch {
        // Keep the meta endpoint when the override does not parse.
        return null;
    }
}

function resolveEndpoints() {
    const meta = document.querySelector('meta[name="pickaxe-multiplayer-health"]')?.content;
    let health = null;
    try {
        health = new URL(meta);
    } catch {
        health = null;
    }
    health = relayOverride() ?? health;
    if (!health) return null;
    const socket = new URL(health);
    socket.protocol = health.protocol === 'https:' ? 'wss:' : 'ws:';
    socket.pathname = '/multiplayer';
    socket.search = '';
    socket.hash = '';
    return { healthUrl: health.href, socketUrl: socket.href };
}

const endpoints = resolveEndpoints();
const availability = endpoints
    ? createMultiplayerAvailability({
          probe: createHttpMultiplayerProbe({ url: endpoints.healthUrl }),
          protocol: MINE_PROTOCOL,
          version: VERSION,
          timeoutMs: 3500,
      })
    : null;

// --- Menu state --------------------------------------------------------------
let session = null;
let starting = false;

function renderAvailability({ status }) {
    if (session) return;
    retryButton.hidden = true;
    practiceButton.classList.remove('suggested');
    if (status === 'ready') {
        startButton.disabled = false;
        startButton.setAttribute('aria-busy', 'false');
        startLabel.textContent = '온라인으로 시작';
        menuStatus.textContent = '온라인 채굴터가 열려 있어요. 채널은 자동으로 배정돼요.';
    } else if (status === 'incompatible') {
        startButton.disabled = true;
        startButton.setAttribute('aria-busy', 'false');
        startLabel.textContent = '온라인으로 시작';
        menuStatus.textContent =
            '게임 버전이 서버와 맞지 않아 온라인에 들어갈 수 없어요. 새로고침해 주세요.';
        retryButton.hidden = false;
    } else if (status === 'unavailable' || status === 'closed') {
        startButton.disabled = true;
        startButton.setAttribute('aria-busy', 'false');
        startLabel.textContent = '온라인 준비 중';
        menuStatus.textContent =
            '지금은 온라인 채굴터에 연결할 수 없어요. 혼자 연습으로 먼저 익혀 보세요.';
        practiceButton.classList.add('suggested');
        retryButton.hidden = false;
    } else {
        startButton.disabled = true;
        startButton.setAttribute('aria-busy', 'true');
        startLabel.textContent = '연결 확인 중…';
        menuStatus.textContent = '온라인 채굴터를 확인하고 있어요.';
    }
}

availability?.subscribe(renderAvailability);
renderAvailability(availability?.state ?? { status: 'unavailable' });
availability?.start(6000);

retryButton.addEventListener('click', () => {
    sound.unlock();
    void availability?.check();
});

function showMenu(focusTarget = startButton) {
    session?.destroy({ leave: true });
    session = null;
    gameRoot.hidden = true;
    menu.hidden = false;
    menuArt.setActive(true);
    renderAvailability(availability?.state ?? { status: 'unavailable' });
    availability?.start(6000);
    showBestRecord();
    (focusTarget.disabled ? practiceButton : focusTarget).focus({ preventScroll: true });
}

function startGame(mode) {
    if (session || starting) return;
    if (!commitNickname()) return;
    starting = true;
    sound.unlock();
    availability?.stop();
    menu.hidden = true;
    gameRoot.hidden = false;
    menuArt.setActive(false);
    if (recordData) {
        recordData = { ...recordData, plays: recordData.plays + 1 };
        records
            .update((data) => {
                data.plays += 1;
            })
            .catch(() => {});
    }
    session = createGameSession({
        mode,
        seed,
        guest,
        socketUrl: endpoints?.socketUrl ?? null,
        protocol: MINE_PROTOCOL,
        version: VERSION,
        metrics,
        sound,
        toast,
        onProgress,
        onExit: () => showMenu(mode === 'online' ? startButton : practiceButton),
        onConnection(info) {
            if (info.phase === 'incompatible') {
                // Surface the version error in the menu too; the player
                // exits with Esc/menu instead of being bounced silently.
                void availability?.check();
            }
        },
    });
    starting = false;
}

get('entry-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (session || starting) return;
    if (!commitNickname()) return;
    // Re-check right before joining: a stale "ready" must not send the
    // player into a relay that has since filled or changed version.
    startButton.disabled = true;
    startButton.setAttribute('aria-busy', 'true');
    startLabel.textContent = '연결 확인 중…';
    const { status } = (await availability?.check()) ?? { status: 'unavailable' };
    if (status !== 'ready') {
        renderAvailability({ status });
        (status === 'unavailable' ? practiceButton : retryButton).focus({
            preventScroll: true,
        });
        return;
    }
    startGame('online');
});

practiceButton.addEventListener('click', () => startGame('offline'));

// --- Sound toggle (menu + HUD stay in sync) ----------------------------------
const soundButtons = [get('menu-sound-toggle'), get('sound-toggle')];
function renderSound() {
    for (const button of soundButtons) {
        button.setAttribute('aria-pressed', String(sound.enabled));
        button.setAttribute('aria-label', sound.enabled ? '소리 끄기' : '소리 켜기');
        const icon = button.querySelector('span');
        if (icon) icon.textContent = sound.enabled ? '🔊' : '🔇';
    }
}
for (const button of soundButtons)
    button.addEventListener('click', () => {
        sound.toggle();
        renderSound();
        if (sound.enabled) sound.playUi();
        if (!gameRoot.hidden) get('field').focus({ preventScroll: true });
    });
renderSound();
window.addEventListener('keydown', (event) => {
    if (event.code !== 'KeyM' || event.repeat) return;
    if (event.target?.closest?.('input, select, textarea')) return;
    sound.toggle();
    renderSound();
});

// --- Boot ----------------------------------------------------------------------
if (params.get('offline') === '1') {
    startGame('offline');
} else if (matchMedia('(pointer: fine)').matches) {
    nicknameInput.focus({ preventScroll: true });
    nicknameInput.select();
}

// PWA: 오프라인 셸 등록과 설치 버튼. iframe/프리뷰에서는 등록하지 않는다.
const installButton = get('install-app');
if (window.top === window.self && 'serviceWorker' in navigator) {
    const pwa = registerPwa({
        serviceWorker: './sw.js',
        onError: (error) => console.warn('PWA:', error.message),
        onInstallable: () => {
            installButton.hidden = false;
        },
    });
    installButton.addEventListener('click', async () => {
        if (await pwa.install()) installButton.hidden = true;
    });
}
