import { createMineWorld, minerals, tickMs, pickaxes } from './world/world.js';
import {
    copperRavineCenter,
    ironRidgeCenter,
    onlineCopperRavineCenter,
    onlineIronRidgeCenter,
} from './world/spawn.js';
import { createMineView } from './render/view.js';
import { createStick } from './ui/stick.js';
import { createPresentationGate } from './ui/event-gate.js';
import { createOnlineClient, createPlayback } from './online/client.js';
import { DEFAULT_EMOTES } from './vendor/gamekit/emotes.js';

// One play session (online or offline practice) bound to the HUD in
// index.html. main.js owns the menu shell and availability checks; this
// module owns input, the render loop, HUD refresh, and session teardown so
// returning to the menu never leaks listeners or sockets.
//
// Offline runs the identical world (createMineWorld with online:false) at
// the fixed 30 TPS tick; online runs the same deterministic world as a
// replica of the channel, predicting ahead of the relay's sealed batches
// with rollback, and renders the predicted head through 1-tick
// interpolation.
export function createGameSession({
    mode,
    seed,
    guest,
    socketUrl = null,
    protocol,
    version,
    metrics = null,
    sound,
    toast = () => {},
    onExit = () => {},
    onProgress = () => {},
    onConnection = () => {},
}) {
    const onlineMode = mode === 'online';
    const get = (id) => document.getElementById(id);
    const canvas = get('field');
    const arena = get('game');
    const status = get('status');
    const objective = get('objective');
    const resetButton = get('reset');
    const onlinePanel = get('online-panel');
    const connectionStatus = get('connection-status');
    const compass = get('center-compass');
    const centerDistance = get('center-distance');
    const expeditionBoss = get('expedition-boss');
    const expeditionPlates = get('expedition-plates');
    const expeditionMeter = get('expedition-meter');
    const expeditionOpening = get('expedition-opening');
    const expeditionVictoryMs = 2400;
    let expeditionVictoryAt = -Infinity;
    const mineMap = get('mine-map');
    const mineMapContext = mineMap.getContext('2d');
    const mineRank = get('mine-rank');
    const mineRankList = get('mine-rank-list');
    const tool = get('tool');
    const comboBadge = get('combo');
    const playerName = get('player-name');
    const breakCount = get('break-count');
    const nextTool = get('next-tool');
    const ingredientList = get('ingredients');
    ingredientList.replaceChildren();
    const ingredients = Object.entries(minerals).map(([id, ore]) => {
        const item = document.createElement('li');
        const gem = document.createElement('i');
        const title = document.createElement('span');
        const count = document.createElement('b');
        gem.className = 'chip';
        item.style.setProperty('--ore', ore.color);
        item.style.setProperty('--ore-light', ore.light);
        gem.setAttribute('aria-hidden', 'true');
        title.textContent = ore.name;
        item.append(gem, title, count);
        ingredientList.append(item);
        return { id, item, count };
    });
    const touchControls = arena.querySelector('.touch-sticks');
    const touchScreen = matchMedia('(pointer: coarse)');
    const view = createMineView(canvas, touchControls);

    let destroyed = false;
    let raf = 0;
    let world = null;
    let offlinePlayback = null;
    let online = null;
    let lastFrame;
    let lastHudFrame = -Infinity;
    let renderedLevel = -1;
    let carry = 0;
    let queuedDash = false;
    let sentMovement = '';
    let sentAt = -Infinity;
    let lastDashAt = -Infinity;
    let lastMapAt = -Infinity;
    let rankKey = '';
    let progressKey = '';
    let expeditionKind = null;
    // Milestone toasts (upgrade, expedition complete) claim the mark's
    // deterministic eventId so a predicted toast that rolls back and
    // re-confirms does not toast twice. The synthetic key is claimed
    // alongside as a fallback for when the mark already expired from
    // the snapshot; either key suppresses the repeat.
    const toastGate = createPresentationGate();
    function claimToast(state, kind, syntheticKey) {
        const mark = state.marks?.findLast(
            (entry) => entry.kind === kind && entry.playerId === localPlayerId(),
        );
        const fresh = toastGate.claim(syntheticKey);
        const markFresh = mark ? toastGate.claim(mark.eventId) : true;
        return fresh && markFresh;
    }
    let wasOnline = false;
    let everOnline = false;
    const held = new Set();
    const moveKeys = [
        'KeyW',
        'KeyA',
        'KeyS',
        'KeyD',
        'ArrowUp',
        'ArrowLeft',
        'ArrowDown',
        'ArrowRight',
    ];
    const emoteBubbles = new Map();
    const listeners = new AbortController();
    const { signal } = listeners;

    playerName.textContent = guest.nickname;
    updateText(status, onlineMode ? '공유 채굴터에 연결하는 중이에요.' : '채굴터 준비 중…');
    onlinePanel.hidden = false;
    onlinePanel.dataset.phase = onlineMode ? 'connecting' : 'offline';
    updateText(connectionStatus, onlineMode ? '접속 중' : `혼자 연습 · 시드 ${seed}`);
    resetButton.title = onlineMode ? '다시 연결' : '처음부터 다시';
    resetButton.setAttribute('aria-label', onlineMode ? '다시 연결' : '처음 상태로 되돌리기');

    // Emote bar: GameKit DEFAULT_EMOTES over the wire as {type:'emote',id};
    // mountEmotes' DOM anchors do not fit a canvas world, so bubbles render
    // in view.js above each miner instead. Keys 1-5 mirror the buttons.
    const emoteBar = get('emote-bar');
    emoteBar.replaceChildren(
        ...DEFAULT_EMOTES.map((emote, index) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.emote = emote.id;
            button.title = `${emote.label} (${index + 1})`;
            button.setAttribute('aria-label', `이모트 ${emote.label}`);
            button.textContent = emote.icon;
            button.addEventListener(
                'click',
                () => {
                    sendEmote(emote.id);
                    emoteBar.classList.remove('open');
                    canvas.focus({ preventScroll: true });
                },
                { signal },
            );
            return button;
        }),
    );

    const emoteToggle = get('emote-toggle');
    emoteToggle.addEventListener(
        'click',
        () => {
            const open = emoteBar.classList.toggle('open');
            emoteToggle.setAttribute('aria-expanded', String(open));
            canvas.focus({ preventScroll: true });
        },
        { signal },
    );

    const moveStick = createStick(get('move-stick'), () => sound.unlock(), {
        signal,
        onVector() {
            if (online) sendInput(performance.now());
        },
    });

    function updateText(node, text) {
        if (node.textContent !== String(text)) node.textContent = text;
    }

    function localPlayerId() {
        return onlineMode ? online?.info().playerId || 'me' : 'solo';
    }

    function sendEmote(id) {
        sound.unlock();
        emoteBubbles.set(localPlayerId(), { id, shownAt: performance.now() });
        online?.showEmote(localPlayerId(), id);
        online?.sendEmote(id);
        sound.playEmote();
    }

    function requestDash() {
        const now = performance.now();
        if (now - lastDashAt < 90) return;
        lastDashAt = now;
        sound.unlock();
        if (online) {
            if (online.info().phase !== 'online') return;
            queuedDash = true;
            sendInput(now);
        } else {
            world?.dash();
        }
    }

    function resetInputs() {
        queuedDash = false;
        held.clear();
        moveStick.reset();
        world?.cancelDash();
        if (online && online.info().phase === 'online') online.send({ x: 0, y: 0, dash: false });
        sentMovement = '';
    }

    function connectionText({ phase, channel, attempt, reason }) {
        if (phase === 'online') return channel ? `채널 ${channel}` : '온라인';
        if (phase === 'connecting')
            return reason === 'invalid-session' ? '새로 입장 중' : '접속 중';
        if (phase === 'reconnecting') {
            if (reason === 'retry-later') return '채널이 가득 참 · 재시도 중';
            return attempt > 1 ? `다시 연결 중 (${attempt}번째)` : '다시 연결 중';
        }
        if (phase === 'incompatible') return '버전이 맞지 않아요';
        return '연결 끊김';
    }

    function updateConnection(info) {
        const { phase } = info;
        onlinePanel.hidden = false;
        onlinePanel.dataset.phase = phase;
        compass.hidden = phase !== 'online';
        if (phase !== 'online') {
            expeditionBoss.hidden = true;
            expeditionVictoryAt = -Infinity;
            mineMap.hidden = true;
            mineRank.hidden = true;
        }
        updateText(connectionStatus, connectionText(info));
        if (phase === 'online') {
            resetInputs();
            updateText(status, '');
            // The first join stays quiet; a rejoin after a drop toasts.
            if (!wasOnline && everOnline)
                toast('다시 연결됐어요', '같은 광부로 복귀했어요.', 'online');
            wasOnline = true;
            everOnline = true;
        } else if (phase === 'connecting') {
            updateText(
                status,
                info.reason === 'invalid-session'
                    ? '이전 자리가 만료돼 새로 입장하고 있어요.'
                    : '공유 채굴터에 연결하는 중이에요.',
            );
        } else if (phase === 'reconnecting') {
            resetInputs();
            updateText(
                status,
                info.reason === 'retry-later'
                    ? '채널이 가득 찼어요. 자리가 나면 자동으로 들어가요.'
                    : '연결이 끊겼어요. 자동으로 다시 연결하고 있어요.',
            );
            if (wasOnline) toast('연결이 끊겼어요', '30초 안에 같은 자리로 복귀해요.', 'warn');
            wasOnline = false;
        } else if (phase === 'incompatible') {
            resetInputs();
            updateText(status, '게임 버전이 서버와 맞지 않아요. 새로고침한 뒤 다시 들어와 주세요.');
            toast('버전이 맞지 않아요', '새로고침하면 최신 버전으로 접속해요.', 'error');
            wasOnline = false;
        }
        onConnection(info);
    }

    function showRank(state) {
        const entries = state.ranking ?? [];
        mineRank.hidden = entries.length < 2;
        if (mineRank.hidden) return;
        const key = entries.map(({ id, breaks, name }) => `${id}:${breaks}:${name}`).join(',');
        if (key === rankKey) return;
        rankKey = key;
        const rows = entries.map(({ id, breaks, name }) => {
            const row = document.createElement('li');
            const self = id === state.player.id;
            row.dataset.self = self;
            row.textContent = name || (self ? guest.nickname : '광부 ' + String(id).slice(-4));
            const score = document.createElement('b');
            score.textContent = breaks;
            row.append(score);
            return row;
        });
        mineRankList.replaceChildren(...rows);
    }

    function drawMineMap(state) {
        if (state.time >= lastMapAt && state.time - lastMapAt < 100) return;
        lastMapAt = state.time;
        const ctx = mineMapContext;
        const cx = mineMap.width / 2;
        const cy = mineMap.height / 2;
        const scale = 0.09;
        ctx.fillStyle = '#243c30';
        ctx.fillRect(0, 0, mineMap.width, mineMap.height);
        ctx.fillStyle = '#355041';
        for (let i = 0; i < mineMap.width; i += 16) ctx.fillRect(i, 0, 1, mineMap.height);
        for (let i = 0; i < mineMap.height; i += 16) ctx.fillRect(0, i, mineMap.width, 1);
        for (const rock of state.rocks) {
            const x = cx + (rock.x - state.player.x) * scale;
            const y = cy + (rock.y - state.player.y) * scale;
            const size = rock.guardian || rock.boss ? 4 : rock.lode ? 3 : 1.5;
            ctx.fillStyle = rock.guardian ? '#ff8172' : minerals[rock.id].color;
            ctx.fillRect(x - size, y - size, size * 2, size * 2);
        }
        for (const passage of state.expedition?.passages ?? []) {
            const x = cx + (passage.x - state.player.x) * scale;
            const y = cy + (passage.y - state.player.y) * scale;
            ctx.fillStyle = passage.open ? '#8ee3c8' : '#d59173';
            ctx.fillRect(x - 3, y - 3, 6, 6);
        }
        for (const other of state.others ?? []) {
            const x = cx + (other.x - state.player.x) * scale;
            const y = cy + (other.y - state.player.y) * scale;
            ctx.fillStyle = '#8ed5dc';
            ctx.fillRect(x - 2, y - 2, 4, 4);
        }
        ctx.fillStyle = '#fff4bb';
        ctx.beginPath();
        ctx.arc(cx, cy, 3, 0, Math.PI * 2);
        ctx.fill();
    }

    function showExpeditionBoss(state) {
        const boss = state.expedition?.boss;
        if (!state.expedition || state.time < expeditionVictoryAt) expeditionVictoryAt = -Infinity;
        const victory = state.marks.findLast(
            (mark) => mark.kind === 'bossVictory' && mark.at <= state.time,
        );
        if (victory) expeditionVictoryAt = Math.max(expeditionVictoryAt, victory.at);
        const justWon = state.time - expeditionVictoryAt < expeditionVictoryMs;
        const returned = state.expedition?.completed && state.expedition.kind === 'lode';
        const readyToReturn = state.expedition?.completed && state.expedition.kind === 'passage';
        const completed = !boss && (justWon || readyToReturn);
        expeditionBoss.hidden = !boss && !completed && !returned;
        if (expeditionBoss.hidden) return;
        const seconds = Math.ceil(((boss?.exposedUntilMs ?? 0) - state.time) / 100) / 10;
        const exposed = seconds > 0;
        if (expeditionBoss.dataset.exposed !== String(exposed))
            expeditionBoss.dataset.exposed = exposed;
        if (expeditionBoss.dataset.completed !== String(completed || Boolean(returned)))
            expeditionBoss.dataset.completed = completed || Boolean(returned);
        expeditionMeter.hidden = !boss;
        if (boss) {
            const unitCount = boss.plates ? boss.maxPlates : boss.coreHits;
            const remaining = boss.plates || boss.coreHp;
            const portion = String(remaining / unitCount);
            if (expeditionMeter.style.getPropertyValue('--plates') !== portion)
                expeditionMeter.style.setProperty('--plates', portion);
            const division = 100 / unitCount + '%';
            if (expeditionMeter.style.getPropertyValue('--division') !== division)
                expeditionMeter.style.setProperty('--division', division);
        }
        updateText(
            expeditionPlates,
            boss
                ? boss.plates
                    ? '대광맥 · 방어판 ' + boss.plates + '/' + boss.maxPlates
                    : '대광맥 코어 · ' + boss.coreHp + '/' + boss.coreHits
                : returned
                  ? '원정 완주 · 다이아 곡괭이'
                  : '대광맥 격파',
        );
        updateText(
            expeditionOpening,
            !boss || boss.coreHp === 0
                ? returned
                    ? '귀환 캠프를 나침반에 표시했어요'
                    : readyToReturn
                      ? '귀환 통로가 열렸어요'
                      : '거대 결정이 무너졌어요'
                : exposed
                  ? '약점 노출 ' + seconds.toFixed(1) + '초'
                  : boss.pulsing
                    ? boss.coreHp === 1
                        ? '최후 파동 · 낙석과 바닥 표시를 피하세요'
                        : '코어 파동 · 바닥 표시를 피하세요'
                    : boss.quaking
                      ? boss.plates === 0
                          ? '코어가 깨어나요 · 낙석을 피하세요'
                          : '연속 낙석 · 마지막 충격 뒤에 반격하세요'
                      : boss.plates === 0
                        ? '코어가 두 번 돌진한 뒤 파동을 일으켜요'
                        : boss.plates === 1
                          ? '붕괴 직전 · 낙석 범위를 피하세요'
                          : boss.plates <= 3
                            ? '균열이 퍼졌어요 · 낙석 주의'
                            : '돌진이 끝나면 약점이 열려요',
        );
    }

    function objectiveText(state) {
        if (state.expedition?.label) return `목표 · ${state.expedition.label}`;
        if (state.level === 0) return '목표 · 연습 돌 무리에서 돌 모아 돌 곡괭이 만들기';
        if (state.level === 1) return '목표 · 구리 광맥에서 구리 모으기';
        if (state.level === 2) return '목표 · 철 능선에서 철 모으기';
        if (state.level === 3) return '목표 · 황금 협곡에서 금 모으기';
        if (state.level === 4) return '목표 · 대광맥 보스 도전';
        return '목표 · 다이아 곡괭이 완성';
    }

    function reportProgress(state) {
        const breaks = state.stats?.kills ?? 0;
        const completed = Boolean(state.expedition?.completed);
        const key = `${state.level}:${breaks}:${completed}`;
        if (key === progressKey) return;
        progressKey = key;
        onProgress({ level: state.level, breaks, expeditionCompleted: completed });
    }

    function refresh(state) {
        const nearPrimed = state.rocks?.some(
            (rock) =>
                (rock.primed || rock.cracks?.some((crack) => crack.armed)) &&
                Math.hypot(rock.x - state.player.x, rock.y - state.player.y) < 190,
        );
        // The tutorial checklist stays until the loop is proven: first
        // upgrade done and a dozen breaks in.
        const miningStep =
            state.level >= 2 || (state.level >= 1 && (state.stats?.kills ?? 0) >= 12)
                ? 'delve'
                : state.stats?.kills > 0 || state.stats?.pickups > 0
                  ? 'gather'
                  : nearPrimed
                    ? 'ram'
                    : 'strike';
        if (arena.dataset.miningStep !== miningStep) arena.dataset.miningStep = miningStep;
        const current = pickaxes[state.level];
        const next = pickaxes[state.level + 1];
        if (renderedLevel !== state.level) {
            const upgraded = renderedLevel >= 0 && state.level > renderedLevel;
            renderedLevel = state.level;
            updateText(tool, current.name);
            tool.style.setProperty('--tool-color', current.color);
            updateText(nextTool, next ? '다음 · ' + next.name : '다이아 곡괭이 완성');
            for (const { id, item } of ingredients)
                item.hidden = next ? !(id in next.recipe) : false;
            if (
                upgraded &&
                claimToast(state, 'upgrade', 'toast:upgrade:' + localPlayerId() + ':' + state.level)
            )
                toast(
                    `${current.name} 완성!`,
                    current.ore
                        ? `이제 ${minerals[current.ore].name}를 캘 수 있어요. 스윙·대시도 빨라졌어요.`
                        : '최고 등급 곡괭이를 만들었어요.',
                    'upgrade',
                );
        }
        for (const { id, item, count } of ingredients) {
            if (item.hidden) continue;
            const need = next?.recipe[id];
            updateText(count, need ? state.bag[id] + '/' + need : state.bag[id]);
            const progress = need ? Math.round(Math.min(1, state.bag[id] / need) * 100) + '%' : '';
            if (item.style.getPropertyValue('--progress') !== progress)
                item.style.setProperty('--progress', progress);
        }
        updateText(breakCount, `파쇄 ${state.stats?.kills ?? 0} · 점수 ${state.stats?.score ?? 0}`);
        const combo = state.combo?.count ?? state.stats?.combo ?? 0;
        comboBadge.hidden = combo < 2;
        if (!comboBadge.hidden) updateText(comboBadge, `${combo} 콤보!`);
        const dashLeft = Math.max(0, (state.dash?.readyAt ?? 0) - state.time);
        const dashFraction = state.dash?.cooldownMs
            ? Math.min(1, dashLeft / state.dash.cooldownMs)
            : 0;
        dashButton.style.setProperty('--dash-cooldown', String(dashFraction));
        dashButton.dataset.ready = dashLeft <= 0 ? 'true' : 'false';
        if (state.player.name) updateText(playerName, state.player.name);
        const goal = objectiveText(state);
        objective.hidden = !goal;
        updateText(objective, goal);
        const kind = state.expedition?.kind ?? null;
        if (kind !== expeditionKind) {
            if (expeditionKind !== null && kind === 'boss')
                toast('대광맥에 도착했어요', '방어판을 벗기고 핵을 노리세요.', 'expedition');
            else if (
                expeditionKind !== null &&
                state.expedition?.completed &&
                claimToast(
                    state,
                    'expeditionReturn',
                    'toast:expedition-complete:' + localPlayerId(),
                )
            )
                toast('원정 완주!', '다이아 곡괭이를 완성했어요.', 'expedition');
            expeditionKind = kind;
        }
        reportProgress(state);
        const dashReady = state.time >= (state.dash?.readyAt ?? 0);
        const prompt = nearPrimed
            ? dashReady
                ? touchScreen.matches
                    ? '금이 갔어요! 오른쪽 대시 버튼으로 밀어붙여 연쇄 파쇄!'
                    : '금이 갔어요! Space·클릭 대시로 밀어붙여 연쇄 파쇄!'
                : '대시 충전 중… 스틱으로 밀어붙여도 깨져요'
            : null;
        updateText(
            status,
            prompt ||
                (online && online.info().phase !== 'online'
                    ? connectionText(online.info()) + '…'
                    : state.message) ||
                (state.level > 0
                    ? ''
                    : touchScreen.matches
                      ? '돌 쪽으로 이동하면 자동 채굴 · 오른쪽 버튼 대시로 파쇄'
                      : '돌 쪽으로 이동하면 자동 채굴 · Space·클릭 대시로 파쇄'),
        );
        const { center, expedition } = state;
        const compactFight = Boolean(expedition?.boss) && !expedition.completed;
        if (online) {
            if (online.info().phase !== 'online') return;
            const { channel } = online.info();
            updateText(connectionStatus, channel ? '채널 ' + channel : '온라인');
            if (compactFight) mineRank.hidden = true;
            else showRank(state);
        }
        // Level 0 points at the tutorial cluster, never at the far boss.
        const tutorialRock =
            state.level === 0
                ? state.rocks
                      .filter((rock) => rock.tutorial || rock.slot?.tutorial)
                      .sort(
                          (a, b) =>
                              Math.hypot(a.x - state.player.x, a.y - state.player.y) -
                              Math.hypot(b.x - state.player.x, b.y - state.player.y),
                      )[0]
                : null;
        const goalPoint =
            expedition ??
            (state.level === 0
                ? tutorialRock
                : state.level === 1
                  ? onlineMode
                      ? onlineCopperRavineCenter
                      : copperRavineCenter
                  : state.level === 2
                    ? onlineMode
                        ? onlineIronRidgeCenter
                        : ironRidgeCenter
                    : center);
        const goalDistance = goalPoint
            ? Math.hypot(goalPoint.x - state.player.x, goalPoint.y - state.player.y)
            : Infinity;
        compass.hidden = compactFight || !goalPoint || goalDistance < 95;
        mineMap.hidden = compass.hidden;
        showExpeditionBoss(state);
        if (!compass.hidden) {
            drawMineMap(state);
            const label =
                expedition?.label ??
                (state.level === 0
                    ? '연습 돌 무리'
                    : state.level === 1
                      ? '구리 광맥'
                      : state.level === 2
                        ? '철 능선'
                        : '대광맥');
            const x = goalPoint.x - state.player.x;
            const y = goalPoint.y - state.player.y;
            compass.style.setProperty('--bearing', view.screenAngle({ x, y }) + 'rad');
            updateText(centerDistance, label + ' ' + Math.round(goalDistance / 10) + 'm');
        }
    }

    function getAxes() {
        const stick = moveStick.read();
        if (stick.x || stick.y) return view.stickVector(stick);
        const any = (...keys) => keys.some((key) => held.has(key));
        return view.worldVector(
            Number(any('KeyD', 'ArrowRight')) - Number(any('KeyA', 'ArrowLeft')),
            Number(any('KeyS', 'ArrowDown')) - Number(any('KeyW', 'ArrowUp')),
        );
    }

    function sendInput(now) {
        if (!online) return;
        const { x, y } = getAxes();
        const movement = x.toFixed(3) + ':' + y.toFixed(3);
        if (!queuedDash && movement === sentMovement && now - sentAt < 100) return;
        if (!online.send({ x, y, dash: queuedDash })) return;
        sentMovement = movement;
        sentAt = now;
        queuedDash = false;
    }

    function startOffline() {
        world = createMineWorld(seed, { online: false });
        world.state.player.id = 'solo';
        world.state.player.name = guest.nickname;
        offlinePlayback = createPlayback(tickMs);
        offlinePlayback.push(world.state);
        refresh(world.state);
        view.draw(world.state, performance.now());
    }

    function frame(now) {
        if (destroyed) return;
        raf = requestAnimationFrame(frame);
        metrics?.frame(now);
        const sampleStart = metrics ? performance.now() : 0;
        let state;
        if (online) {
            sendInput(now);
            state = online.sample(now);
        } else if (world) {
            if (lastFrame !== undefined) carry += Math.min(80, now - lastFrame);
            lastFrame = now;
            const axes = getAxes();
            while (carry >= tickMs) {
                world.step(axes);
                world.state.player.id = 'solo';
                world.state.player.name = guest.nickname;
                offlinePlayback.push(world.state);
                carry -= tickMs;
            }
            state = offlinePlayback.sample(now);
            if (state) {
                for (const [player, bubble] of emoteBubbles)
                    if (now - bubble.shownAt > 1900) emoteBubbles.delete(player);
                state = { ...state, emoteBubbles };
            }
        }
        if (metrics) metrics.record('sampleMs', performance.now() - sampleStart);
        if (state) {
            const drawStart = metrics ? performance.now() : 0;
            view.draw(state, now);
            if (metrics) metrics.record('drawMs', performance.now() - drawStart);
            metrics?.record('renderScale', view.renderScale());
            sound.playMarks(state, { nearRadius: online ? 380 : Infinity });
            if (now - lastHudFrame >= tickMs) {
                lastHudFrame = now;
                const hudStart = metrics ? performance.now() : 0;
                refresh(state);
                if (metrics) metrics.record('hudMs', performance.now() - hudStart);
            }
        }
        metrics?.render(now);
    }

    canvas.addEventListener(
        'pointerdown',
        (event) => {
            if (event.button !== 0 || event.pointerType === 'touch') return;
            canvas.focus({ preventScroll: true });
            requestDash();
        },
        { signal },
    );
    const dashButton = get('dash-button');
    dashButton.addEventListener(
        'pointerdown',
        (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            requestDash();
        },
        { signal },
    );
    dashButton.addEventListener(
        'click',
        (event) => {
            if (event.detail === 0) requestDash();
        },
        { signal },
    );
    resetButton.addEventListener(
        'click',
        () => {
            sound.unlock();
            resetInputs();
            if (online) {
                online.connect();
                canvas.focus({ preventScroll: true });
                return;
            }
            world?.dispose();
            renderedLevel = -1;
            progressKey = '';
            expeditionKind = null;
            toastGate.reset();
            sound.resetHeard();
            startOffline();
            canvas.focus({ preventScroll: true });
        },
        { signal },
    );
    get('return-menu').addEventListener('click', () => onExit(), { signal });

    window.addEventListener(
        'keydown',
        (event) => {
            if (destroyed) return;
            const target = event.target;
            const inField = target?.closest?.('input, select, textarea');
            if (event.code === 'Escape' && !inField) {
                event.preventDefault();
                onExit();
                return;
            }
            if (inField || target?.closest?.('button')) return;
            if (moveKeys.includes(event.code)) {
                event.preventDefault();
                if (event.repeat || held.has(event.code)) return;
                held.add(event.code);
                if (online) sendInput(performance.now());
                return;
            }
            if (
                event.code === 'Space' ||
                event.code === 'ShiftLeft' ||
                event.code === 'ShiftRight'
            ) {
                event.preventDefault();
                if (!event.repeat) requestDash();
                return;
            }
            const emoteIndex = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'].indexOf(
                event.code,
            );
            if (emoteIndex >= 0 && !event.repeat) {
                sendEmote(DEFAULT_EMOTES[emoteIndex].id);
            }
        },
        { signal },
    );
    window.addEventListener(
        'keyup',
        (event) => {
            if (held.delete(event.code) && online) sendInput(performance.now());
        },
        { signal },
    );
    window.addEventListener('blur', resetInputs, { signal });
    window.addEventListener('pagehide', resetInputs, { signal });
    document.addEventListener(
        'visibilitychange',
        () => {
            if (document.hidden) resetInputs();
        },
        { signal },
    );
    touchScreen.addEventListener('change', resetInputs, { signal });

    if (onlineMode) {
        online = createOnlineClient({
            url: socketUrl,
            guest,
            protocol,
            version,
            metrics,
            onChange: updateConnection,
            onEmote: () => sound.playEmote(),
        });
        online.connect();
    } else {
        startOffline();
    }
    raf = requestAnimationFrame(frame);
    canvas.focus({ preventScroll: true });

    return {
        destroy({ leave = true } = {}) {
            if (destroyed) return;
            destroyed = true;
            cancelAnimationFrame(raf);
            listeners.abort();
            moveStick.reset();
            if (online) {
                if (leave) online.leave();
                else online.disconnect();
            }
            world?.dispose();
            view.destroy?.();
            emoteBar.replaceChildren();
            arena.dataset.miningStep = 'strike';
        },
        info() {
            return online ? online.info() : { phase: 'offline', channel: '', playerId: 'solo' };
        },
    };
}
