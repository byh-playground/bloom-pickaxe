// Snapshot playback: interpolate between confirmed world states on a
// jitter-absorbing clock, extrapolating briefly when packets stall. Used
// for online state and for the offline world alike so both render through
// the same smoothing path.

// One tick of render interpolation over the predicted head. The rollback
// replica already runs ahead of the seal, so the old 100 ms confirmed-tick
// playback delay would only add back the latency prediction removed.
const playbackDelayMs = 34;
const maximumSnapshots = 12;
const maximumDelayMs = 320;
const maxExtrapolationMs = 100;
const mix = (a, b, weight) => a + (b - a) * weight;

export function createPlayback(delayMs = playbackDelayMs, metrics) {
    const frames = [];
    const display = new Map();
    let time, lastFrameAt, firstFrameAt;
    let previous, lastArrival, lastSnapshotTime;
    let targetDelay = delayMs;
    let network = false;
    let started = false;

    function actors(first, second, timing, prefix, identity, visible) {
        const models = [];
        for (const actor of first.values()) {
            const key = identity(actor);
            const cacheKey = prefix + key;
            visible.add(cacheKey);
            const model = display.get(cacheKey) ?? {};
            display.set(cacheKey, model);
            Object.assign(model, actor);
            const next = second.get(key);
            // The next buffered packet can already contain a contact between the samples.
            const blink = next?.hitstopAt <= time && next.hitstopAt > timing.from ? next : actor;
            model.blinkAt = blink.hitstopAt;
            model.blinkUntil = blink.hitstopUntil;
            if (
                next &&
                actor.spawnRevision === next.spawnRevision &&
                Math.hypot(actor.x - next.x, actor.y - next.y) <= 350
            ) {
                const paused = actor.hitstopUntil > timing.from;
                const weight = !paused
                    ? timing.weight
                    : timing.to <= actor.hitstopUntil
                      ? 0
                      : Math.max(0, (time - actor.hitstopUntil) / (timing.to - actor.hitstopUntil));
                model.x = mix(actor.x, next.x, weight);
                model.y = mix(actor.y, next.y, weight);
                if (
                    next.impact?.origin &&
                    next.impact.at > timing.from &&
                    actor.hitstopUntil > timing.from &&
                    time >= actor.hitstopUntil
                )
                    model.impact = { ...next.impact, at: actor.hitstopUntil };
                if (Number.isFinite(actor.z) && Number.isFinite(next.z))
                    model.z = Math.max(0, mix(actor.z, next.z, weight));
            }
            models.push(model);
        }
        return models;
    }
    function index(records, identity) {
        return new Map(records.map((actor) => [identity(actor), { ...actor }]));
    }
    const byId = (actor) => actor.id;
    const byUid = (actor) => actor.uid;

    function push(state, receivedAt) {
        if (frames.length && state.time <= frames.at(-1).state.time) return;
        if (Number.isFinite(receivedAt)) {
            network = true;
            if (lastArrival !== undefined) {
                const gap = receivedAt - lastArrival;
                const step = state.time - lastSnapshotTime;
                const extra = Math.max(0, gap - step);
                targetDelay = Math.min(
                    maximumDelayMs,
                    Math.max(delayMs, delayMs + extra, targetDelay - Math.min(step, 100) * 0.025),
                );
            }
            lastArrival = receivedAt;
            lastSnapshotTime = state.time;
        }
        frames.push({
            state: {
                ...state,
                bag: { ...state.bag },
                marks: [...state.marks],
            },
            players: index([state.player, ...(state.others ?? [])], byId),
            rocks: index(state.rocks, byUid),
            shards: index(state.shards, byId),
            finishSplits: state.marks.filter((mark) => mark.kind === 'split' && mark.finisher),
        });
        if (frames.length > maximumSnapshots) previous = frames.shift();
    }

    function sample(now) {
        if (!frames.length) return null;
        const newest = frames.at(-1).state.time;
        if (time === undefined) time = frames[0].state.time;
        firstFrameAt ??= now;
        started ||= newest - time >= targetDelay - 0.001 || now - firstFrameAt >= targetDelay * 1.5;
        const elapsed = lastFrameAt === undefined ? 0 : Math.max(0, now - lastFrameAt);
        lastFrameAt = now;
        // A small clock correction absorbs arrival jitter without resetting the lerp at each packet.
        const lag = newest - time;
        const pace = Math.min(1.12, Math.max(0.72, 1 + (lag - targetDelay) / 300));
        const tail = network && (frames.length > 1 || previous) ? maxExtrapolationMs : 0;
        const lastTime = time;
        if (started)
            time = Math.max(frames[0].state.time, Math.min(newest + tail, time + elapsed * pace));
        if (started) {
            metrics?.record('bufferMs', Math.max(0, newest - time));
            metrics?.record('bufferEmpty', newest - time <= 0.001 ? 1 : 0);
            metrics?.record('extrapolateFrame', time > newest ? 1 : 0);
            metrics?.record('playbackFrozen', elapsed > 0 && time === lastTime ? 1 : 0);
            metrics?.record('targetBufferMs', targetDelay);
        }
        while (frames.length > 1 && frames[1].state.time <= time) previous = frames.shift();
        const first = frames[0];
        const overdue = Math.max(0, time - first.state.time);
        const second = frames[1] ?? (overdue > 0 && previous ? previous : first);
        const extrapolating = second.state.time < first.state.time;
        const poseTime = extrapolating
            ? overdue * (1 - overdue / (2 * maxExtrapolationMs))
            : overdue;
        const weight = first === second ? 0 : poseTime / (second.state.time - first.state.time);
        const timing = { from: first.state.time, to: second.state.time, weight };
        let rockSamples = first.rocks;
        let shardSamples = first.shards;
        let marks = first.state.marks;
        if (timing.to > timing.from) {
            for (const split of second.finishSplits) {
                if (split.at <= timing.from || split.at > time) continue;
                if (rockSamples === first.rocks) {
                    rockSamples = new Map(rockSamples);
                    shardSamples = new Map(shardSamples);
                    marks = [...marks];
                }
                const { rockUid, firstShardId, lastShardId } = split.finisher;
                rockSamples.delete(rockUid);
                for (let id = firstShardId; id <= lastShardId; id++) {
                    const shard = second.shards.get(id);
                    if (shard) shardSamples.set(id, shard);
                }
                marks.push(split);
            }
        }
        const visible = new Set();
        const [player, ...others] = actors(
            first.players,
            second.players,
            timing,
            'p:',
            byId,
            visible,
        );
        const rocks = actors(rockSamples, second.rocks, timing, 'r:', byUid, visible);
        const shards = actors(shardSamples, second.shards, timing, 's:', byId, visible);
        for (const key of display.keys()) if (!visible.has(key)) display.delete(key);
        const actorFor = (actor) =>
            actor?.uid ? display.get('r:' + actor.uid) : display.get('s:' + actor?.id);
        const remap = (entry, field) => {
            const actor = actorFor(entry?.[field]);
            return actor ? { ...entry, [field]: actor } : null;
        };
        return {
            ...first.state,
            time,
            marks,
            player,
            others,
            rocks,
            shards,
            target: remap(first.state.target, 'actor'),
            breaking: remap(first.state.breaking, 'target'),
            breakingOthers: (first.state.breakingOthers ?? [])
                .map((entry) => remap(entry, 'target'))
                .filter(Boolean),
        };
    }
    return {
        push,
        sample,
        reset(clearActors) {
            frames.length = 0;
            time =
                lastFrameAt =
                firstFrameAt =
                previous =
                lastArrival =
                lastSnapshotTime =
                    undefined;
            targetDelay = delayMs;
            network = started = false;
            if (clearActors) display.clear();
        },
    };
}

export function createMinePresentation({ online, metrics }) {
    const playback = createPlayback(playbackDelayMs, metrics);
    let state, displayedPlayer, miningTransition;
    const reset = (clearActors) => {
        playback.reset(clearActors);
        state = displayedPlayer = miningTransition = undefined;
    };
    return {
        reset,
        push(snapshot, now) {
            state = snapshot;
            playback.push(snapshot, online ? now : undefined);
        },
        sample(now) {
            if (!online) return playback.sample(now);
            const scene = playback.sample(now);
            if (!scene) return null;
            if (displayedPlayer?.spawnRevision !== scene.player.spawnRevision) {
            }
            // The local body renders from the predicted head, not the
            // interpolated playback scene (soulmori does the same).
            const canPredict = state && scene.player.spawnRevision === state.player.spawnRevision;
            const swing = scene.swing?.rockUid ? scene.swing : state?.swing;
            const finisher = (mark) =>
                mark.kind === 'finisher' &&
                mark.attackerId === scene.player.id &&
                scene.time < mark.recoilUntil;
            const contactAt =
                scene.marks.findLast(finisher)?.at ??
                state?.marks.findLast(finisher)?.at ??
                (swing?.rockUid ? swing.contactAt : undefined);
            let pose = canPredict ? state.player : scene.player;
            if (canPredict && contactAt !== undefined) {
                miningTransition ??= {
                    at: scene.time,
                    x: (displayedPlayer?.x ?? pose.x) - pose.x,
                    y: (displayedPlayer?.y ?? pose.y) - pose.y,
                };
                const left = Math.max(0, contactAt - scene.time);
                const blend = Math.min(1, left / Math.max(1, contactAt - miningTransition.at));
                if (blend > 0) {
                    pose = {
                        ...pose,
                        x: pose.x + miningTransition.x * blend,
                        y: pose.y + miningTransition.y * blend,
                    };
                }
            } else {
            }
            displayedPlayer = Object.assign(displayedPlayer ?? {}, pose);

            return { ...scene, player: displayedPlayer };
        },
    };
}
