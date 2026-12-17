export { createSimulationHost } from '../vendor/gamekit/simulation-host.js';

// Pages packages these same entry points with GameKit's immutable asset builder.
export const runtimeModuleUrl = new URL('./simulation-runtime.js', import.meta.url);
export const workerUrl = new URL('../vendor/gamekit/simulation-host-worker.js', import.meta.url);
