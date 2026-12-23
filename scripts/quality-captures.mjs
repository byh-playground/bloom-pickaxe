// Progression captures for the expansion-ladder alignment test (QLT-012).
// A steering bot walks the deterministic online world to each ladder zone,
// then the real renderer draws that snapshot at the matching pickaxe level
// in a mobile viewport. Output: PNGs + captures.json for GameKit
// quality-gate shuffle/score. Usage:
//   node scripts/quality-captures.mjs --out <dir>
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';
import { createMineWorld } from '../src/world/world.js';
import { createExpedition } from '../src/world/expedition.js';
import {
    onlineCopperRavineCenter,
    onlineIronRidgeCenter,
    onlineStarter,
    worldCenter,
    worldSector,
} from '../src/world/spawn.js';

const outIndex = process.argv.indexOf('--out');
const outDir = outIndex >= 0 ? process.argv[outIndex + 1] : 'docs/quality/captures';
await mkdir(outDir, { recursive: true });

// Ladder stops in progression order. Gold canyon / rest camp coordinates
// mirror expedition.js sector math (sectors 50,26 and 51,26).
const goldCanyon = {
    x: 50 * worldSector.width + 430,
    y: 26 * worldSector.height + 325,
};
const restCamp = {
    x: 51 * worldSector.width + 110,
    y: 26 * worldSector.height + 518,
};
const stops = [
    { id: 'p0-starter', progress: 0, level: 0, at: onlineStarter, label: '시작 채굴터' },
    { id: 'p25-copper', progress: 25, level: 1, at: onlineCopperRavineCenter, label: '구리 협곡' },
    { id: 'p50-iron', progress: 50, level: 2, at: onlineIronRidgeCenter, label: '철 능선' },
    { id: 'p75-gold', progress: 75, level: 3, at: goldCanyon, label: '황금 협곡' },
    { id: 'p100-return', progress: 100, level: 5, at: restCamp, label: '귀환 캠프' },
];

const world = createMineWorld(17, { online: true });
world.join('capture');
const expedition = createExpedition(worldSector, worldCenter, true);
const snapshots = [];
for (const stop of stops) {
    let stuckTicks = 0;
    let sidestepUntil = -1;
    let sidestepSign = 1;
    let last = null;
    let input = { x: 0, y: 0, dash: false };
    for (let tick = 0; tick < 30000; tick++) {
        if (tick % 15 !== 0) {
            world.tick(new Map([['capture', input]]));
            continue;
        }
        const { player } = world.snapshot('capture');
        const dx = stop.at.x - player.x;
        const dy = stop.at.y - player.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 90) break;
        if (last && Math.hypot(player.x - last.x, player.y - last.y) < 0.4) stuckTicks++;
        else stuckTicks = 0;
        last = { x: player.x, y: player.y };
        // Sidestep when wedged on a rock, like the bot-band harness floor.
        if (stuckTicks > 20 && tick > sidestepUntil) {
            sidestepUntil = tick + 45;
            sidestepSign = -sidestepSign;
            stuckTicks = 0;
        }
        const side = tick <= sidestepUntil ? sidestepSign : 0;
        input = {
            x: dx / dist + side * (-dy / dist),
            y: dy / dist + side * (dx / dist),
            dash: dist > 400,
        };
        world.tick(new Map([['capture', input]]));
        if (tick === 29999) throw new Error(`capture bot never reached ${stop.id}`);
    }
    const snapshot = world.snapshot('capture');
    snapshot.level = stop.level;
    snapshot.target = null;
    snapshot.marks = [];
    snapshot.expedition =
        stop.level >= 3
            ? { ...expedition.objective(snapshot.player, stop.level, 30), boss: null }
            : null;
    snapshots.push({ stop, snapshot });
    console.log(
        `${stop.id}: player=(${Math.round(snapshot.player.x)},${Math.round(snapshot.player.y)}) rocks=${snapshot.rocks.length}`,
    );
}
world.dispose();

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const harness = `<!doctype html><meta charset="utf-8">
<style>html,body{margin:0;height:100%}canvas{width:100vw;height:100dvh;display:block}</style>
<canvas id="game"></canvas>
<script type="module">
import { createMineView } from '/src/render/view.js';
const view = createMineView(document.getElementById('game'), null);
window.renderCapture = (snapshot) => {
    for (let frame = 0; frame < 12; frame++) view.draw(snapshot, 1000 + frame * 16);
};
window.captureReady = true;
</script>`;
const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/__capture.html') {
        res.setHeader('content-type', 'text/html');
        return res.end(harness);
    }
    try {
        const body = await readFile(join(process.cwd(), path));
        res.setHeader('content-type', mime[extname(path)] ?? 'application/octet-stream');
        res.end(body);
    } catch {
        res.statusCode = 404;
        res.end('not found');
    }
});
await new Promise((resolve) => server.listen(0, resolve));
const port = server.address().port;

const browser = await chromium.launch();
const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
});
page.on('pageerror', (error) => console.error('pageerror:', error.message));
await page.goto(`http://localhost:${port}/__capture.html`);
await page.waitForFunction(() => window.captureReady);
const captures = [];
for (const { stop, snapshot } of snapshots) {
    await page.evaluate((state) => window.renderCapture(state), snapshot);
    await page.waitForTimeout(120);
    const file = `${stop.id}.png`;
    await page.screenshot({ path: join(outDir, file) });
    captures.push({ id: stop.id, progress: stop.progress, label: stop.label, file });
    console.log(`captured ${file}`);
}
await writeFile(join(outDir, 'captures.json'), JSON.stringify(captures, null, 2) + '\n');
await browser.close();
server.close();
console.log(`captures.json written to ${outDir}`);
