import { BlobShadowBatch } from '../vendor/gamekit/blob-shadow.js';
import { CameraFeel } from '../vendor/gamekit/camera-feel.js';
import { ParticleSystem, screenViewInto } from '../vendor/gamekit/particles.js';
import {
    PostProcess2D,
    WebGLDevice,
    resolveVisualFloorPreset,
} from '../vendor/gamekit/rendering.js';

// Visual floor for the Canvas2D scene: the finished 2D frame is copied into
// the linear PostProcess2D target (sRGB decode in the copy pass), blob
// shadows and GPU particles draw inside that target so sparks cross the
// bloom threshold, and the med preset resolves (filmic + bloom + vignette)
// to an overlay canvas above the scene canvas. CameraFeel stays display
// only: the view applies its shake/zoom to the 2D layout, never to input.
// If WebGL2 is unavailable the overlay is removed and the plain 2D scene
// shows through, so the game never depends on the floor to boot.
const COPY_VERTEX = `#version 300 es
precision highp float;
in vec2 a_corner;
out vec2 v_uv;
void main() {
    v_uv = a_corner;
    gl_Position = vec4(a_corner * 2.0 - 1.0, 0.0, 1.0);
}
`;
const COPY_FRAGMENT = `#version 300 es
precision highp float;
uniform highp sampler2D u_scene;
in vec2 v_uv;
out vec4 fragColor;
void main() {
    // Canvas rows start at the top; the render target's v=1 is the top.
    vec3 c = texture(u_scene, vec2(v_uv.x, 1.0 - v_uv.y)).rgb;
    vec3 linear = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
    fragColor = vec4(linear, 1.0);
}
`;
const QUAD = Float32Array.of(0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1);

export function createVisualFloor(sceneCanvas, { reducedMotion = false } = {}) {
    const overlay = document.createElement('canvas');
    overlay.className = 'visual-floor';
    overlay.setAttribute('aria-hidden', 'true');
    sceneCanvas.after(overlay);
    let device;
    try {
        device = new WebGLDevice(overlay, {
            alpha: false,
            antialias: false,
            depth: false,
            stencil: false,
        });
    } catch {
        overlay.remove();
        return null;
    }
    const feel = new CameraFeel({ seed: 7, enabled: !reducedMotion });
    const feelOut = {};
    const view = new Float32Array(9);
    let preset = null;
    let post = null;
    let particles = null;
    let shadows = null;
    let copyPipeline = null;
    let copyBuffer = null;
    let sceneTexture = null;
    let width = 0;
    let height = 0;
    let pixelRatio = 1;
    let disposed = false;

    function rebuild(nextWidth, nextHeight, cssWidth, cssHeight) {
        preset = resolveVisualFloorPreset(device, {
            tier: 'med',
            width: cssWidth,
            height: cssHeight,
            devicePixelRatio: pixelRatio,
        });
        post?.dispose();
        post = new PostProcess2D(device, {
            width: nextWidth,
            height: nextHeight,
            hdr: preset.hdr,
            bloomScale: preset.bloomScale,
        });
        if (!particles || particles.stats.capacity !== preset.particleLimit) {
            particles?.dispose();
            particles = new ParticleSystem(device, { preset });
        }
        if (!shadows || shadows.stats.capacity !== preset.shadowLimit) {
            shadows?.dispose();
            shadows = new BlobShadowBatch(device, { preset });
        }
        if (sceneTexture) device.deleteTexture(sceneTexture);
        sceneTexture = null;
        width = nextWidth;
        height = nextHeight;
    }

    return {
        feel,
        get preset() {
            return preset;
        },
        // Advance camera feel; the caller composes shake/zoom into its own
        // display layout so input coordinates never move.
        updateFeel(dtMs) {
            return feel.update(dtMs, feelOut);
        },
        spawnParticles(name, x, y, overrides = {}) {
            if (!particles || disposed) return;
            const scaled = { ...overrides };
            if (scaled.size) scaled.size = scaled.size.map((v) => v * pixelRatio);
            if (scaled.sizeEnd) scaled.sizeEnd = scaled.sizeEnd.map((v) => v * pixelRatio);
            particles.spawn(name, x * pixelRatio, y * pixelRatio, scaled);
        },
        // Present one finished scene frame. Shadow poses are CSS pixels in
        // the same display space the scene was drawn in.
        present({ dtMs, shadowPoses = [], chromaticAberration = 0 }) {
            if (disposed || device.state !== 'ready') return false;
            const cssWidth = sceneCanvas.clientWidth || sceneCanvas.width;
            const cssHeight = sceneCanvas.clientHeight || sceneCanvas.height;
            pixelRatio = cssWidth > 0 ? sceneCanvas.width / cssWidth : 1;
            if (sceneCanvas.width !== width || sceneCanvas.height !== height || !post) {
                rebuild(sceneCanvas.width, sceneCanvas.height, cssWidth, cssHeight);
            }
            if (!copyPipeline) {
                copyPipeline = device.createPipeline({
                    vertex: COPY_VERTEX,
                    fragment: COPY_FRAGMENT,
                    stride: 8,
                    attributes: [{ name: 'a_corner', size: 2, offset: 0 }],
                    uniforms: { u_scene: '1i' },
                });
                copyBuffer = device.createVertexBuffer({ capacityBytes: QUAD.byteLength });
                device.uploadVertices(copyBuffer, QUAD);
            }
            if (!sceneTexture) sceneTexture = device.createTexture(sceneCanvas);
            else device.updateTexture(sceneTexture, sceneCanvas);
            particles.update(dtMs);
            if (!device.beginFrame({ width, height, clearColor: [0, 0, 0, 1] })) return false;
            device.bindRenderTarget(post.target);
            device.draw({
                pipeline: copyPipeline,
                buffer: copyBuffer,
                count: 6,
                uniforms: { u_scene: 0 },
                textures: [sceneTexture],
                blend: false,
            });
            screenViewInto(width, height, view);
            shadows.begin();
            for (const pose of shadowPoses) {
                shadows.addActor({
                    x: pose.x * pixelRatio,
                    y: pose.y * pixelRatio,
                    height: (pose.height ?? 0) * pixelRatio,
                    radius: pose.radius * pixelRatio,
                    alpha: pose.alpha ?? 0.34,
                });
            }
            shadows.draw(view);
            particles.draw(view);
            device.unbindRenderTarget(post.target);
            // Frame-copy compensation: the 2D scene was authored in sRGB,
            // so decoded linear values sit brighter than a linear-authored
            // scene under filmic; pull exposure back and restore saturation
            // to keep the authored palette (bloom still keys off >1 sparks).
            post.resolve({
                ...preset,
                exposure: 0.72,
                saturation: 1.1,
                contrast: 1.04,
                chromaticAberration,
            });
            device.endFrame();
            return true;
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            post?.dispose();
            particles?.dispose();
            shadows?.dispose();
            if (sceneTexture) device.deleteTexture(sceneTexture);
            if (copyPipeline) device.deletePipeline(copyPipeline);
            if (copyBuffer) device.deleteVertexBuffer(copyBuffer);
            overlay.remove();
        },
    };
}
