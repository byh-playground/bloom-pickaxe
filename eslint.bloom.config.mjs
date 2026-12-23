// BLOOM common lint preset (bloom-reference tools/bloom-lint).
// preset.mjs/run.mjs are pinned copies; see tools/bloom-lint/README.md.
// Profiles: src/world is the deterministic simulation (no ambient time,
// no render/ui/online imports), src/** is browser code (no server imports).
import { bloomLint } from './tools/bloom-lint/preset.mjs';

export default bloomLint({
    files: ['src/**/*.js', 'server/**/*.js'],
    browser: ['src/**/*.js'],
    simulation: {
        roots: ['src/world'],
        forbidden: ['src/render/**', 'src/ui/**', 'src/online/**'],
    },
});
