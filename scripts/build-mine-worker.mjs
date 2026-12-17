import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { buildPwaRelease, buildPwaSimulationAssets } from './vendor/gamekit/pwa-build.mjs';

async function bundleAuthority() {
    const { outputFiles, metafile } = await build({
        entryPoints: ['src/online/simulation-runtime.js'],
        bundle: true,
        format: 'esm',
        minify: true,
        metafile: true,
        write: false,
    });
    if (
        outputFiles.length !== 1 ||
        Object.values(metafile.outputs).some(({ imports }) => imports.length > 0)
    ) {
        throw Error('Mine worker runtime must ship as a single self-contained module');
    }
    return outputFiles[0].contents;
}

async function sdkAsset(lock, name) {
    const entry = lock.modules[name];
    if (!entry || entry.file !== name + '.js') throw Error('Missing pinned GameKit asset: ' + name);
    return { bytes: await readFile('src/vendor/gamekit/' + entry.file), sha256: entry.sha256 };
}

export async function packageMineWorker(out, lock) {
    const [runtime, host, worker] = await Promise.all([
        bundleAuthority(),
        sdkAsset(lock, 'simulation-host'),
        sdkAsset(lock, 'simulation-host-worker'),
    ]);
    await buildPwaSimulationAssets({
        out,
        assetDirectory: 'pwa/mine-worker',
        entry: 'src/online/worker-urls.js',
        runtime,
        host,
        worker,
    });
    await buildPwaRelease({ html: resolve(out, 'index.html'), out, check: false });
}
