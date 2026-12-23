// Changed-file BLOOM lint for `npm run check`.
// Base is the merge-base with origin/main (PR changes); on main itself
// that equals HEAD, so fall back to HEAD~1 (the merged PR's files).
// BASE_SHA from the environment wins, matching tools/bloom-lint/run.mjs.
import { execFileSync, spawnSync } from 'node:child_process';

function git(...args) {
    return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

let base = process.env.BASE_SHA;
if (!base && git('status', '--porcelain')) {
    // Dirty tree: run.mjs without BASE_SHA lints the working-tree diff.
    base = undefined;
} else if (!base) {
    try {
        base = git('merge-base', 'HEAD', 'origin/main');
        if (base === git('rev-parse', 'HEAD')) base = git('rev-parse', 'HEAD~1');
    } catch {
        // No origin/main (fresh clone): lint the working tree diff only.
        base = undefined;
    }
}
const result = spawnSync(process.execPath, ['tools/bloom-lint/run.mjs'], {
    stdio: 'inherit',
    env: { ...process.env, ...(base ? { BASE_SHA: base } : {}) },
});
process.exitCode = result.status ?? 1;
