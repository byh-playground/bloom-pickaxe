import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import sonarjs from 'eslint-plugin-sonarjs';

const rule = (description, messages, create) => ({
    meta: { type: 'problem', docs: { description }, schema: [], messages },
    create,
});
const reasons = {
    'sonarjs/cognitive-complexity':
        '의도: 중첩 분기로 인한 수정 위험을 줄입니다. 해결: 독립 판정이나 상태 전이를 이름 있는 동작으로 분리하세요.',
    'max-lines':
        '의도: 한 파일에 여러 책임이 몰리지 않게 합니다. 해결: 변경 이유가 다른 코드만 분리하세요.',
    'max-lines-per-function':
        '의도: 한 함수의 흐름을 한 번에 읽을 수 있게 합니다. 해결: 초기화·판정·표현 등 독립 단계만 분리하세요.',
};
const property = (node) => (node.computed ? node.property.value : node.property.name);
const exportedName = (node) => node.name ?? node.value;
const isFunction = (node) =>
    ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node?.type);
const topLevelBindings = (list) =>
    list.flatMap((node) => {
        if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration')
            return node.declaration ? topLevelBindings([node.declaration]) : [];
        if (node.type === 'FunctionDeclaration' && node.id) return [[node.id.name, node]];
        if (node.type === 'VariableDeclaration')
            return node.declarations
                .filter((item) => item.id.type === 'Identifier')
                .map((item) => [item.id.name, item.init]);
        return [];
    });

function normalizedPath(path) {
    return path.split(sep).join('/');
}

function projectRelative(cwd, filename, specifier, aliases) {
    const suffix = specifier.slice(1).search(/[?#]/u);
    const target = suffix < 0 ? specifier : specifier.slice(0, suffix + 1);
    if (target.startsWith('.'))
        return normalizedPath(relative(cwd, resolve(dirname(filename), target)));
    if (target.startsWith('/')) return normalizedPath(relative(cwd, resolve(cwd, '.' + target)));
    for (const [name, destination] of aliases) {
        if (target === name || (name.endsWith('/') && target.startsWith(name))) {
            const resolved = destination + target.slice(name.length);
            return normalizedPath(relative(cwd, resolve(cwd, resolved.replace(/^\//u, ''))));
        }
    }
    return null;
}

function matchesBoundary(path, roots, patterns) {
    if (roots.some((root) => path === root || path.startsWith(root + '/'))) return true;
    // A bundler may resolve extensionless imports that the browser imports as .js.
    const extensions = /\.[cm]?[jt]sx?$/u.test(path)
        ? [path]
        : [
              path,
              ...['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx'].map(
                  (extension) => path + '.' + extension,
              ),
          ];
    return patterns.some((pattern) =>
        extensions.some((candidate) => posix.matchesGlob(candidate, pattern)),
    );
}

function boundary({ roots, patterns = [], aliases = [] }) {
    return rule(
        '하위 계층에서 상위 계층을 참조하지 않습니다',
        {
            forbidden:
                '경계 위반: {{target}} 참조. 의도: 하위 계층은 렌더·UI·서버 구현에 의존하지 않아야 합니다. 해결: 공용 계약을 가져오거나 호출자가 의존성을 전달하세요.',
            opaque: '계산된 import 경로는 경계를 확인할 수 없습니다. 의도: 계층 참조를 검증합니다. 해결: 고정 문자열 또는 고정 경로의 명시적 선택표로 바꾸세요.',
        },
        (context) => {
            const check = (source) => {
                if (!source) return;
                if (typeof source.value !== 'string') {
                    context.report({ node: source, messageId: 'opaque' });
                    return;
                }
                const target = source.value;
                const path = projectRelative(context.cwd, context.filename, target, aliases);
                if (path !== null && matchesBoundary(path, roots, patterns)) {
                    context.report({
                        node: source,
                        messageId: 'forbidden',
                        data: { target },
                    });
                }
            };
            return {
                ImportDeclaration: (node) => check(node.source),
                ExportNamedDeclaration: (node) => check(node.source),
                ExportAllDeclaration: (node) => check(node.source),
                ImportExpression: (node) => check(node.source),
            };
        },
    );
}

function simulationProfiles(simulation) {
    // Keep previously pinned profiles working; the root form tracks newly added modules.
    if (Array.isArray(simulation)) return { files: simulation, forbidden: [] };
    const { roots, forbidden = [] } = simulation;
    if (
        !Array.isArray(roots) ||
        !roots.length ||
        roots.some(
            (root) =>
                !/^[\w.-]+(?:\/[\w.-]+)*$/u.test(root) ||
                root.split('/').some((part) => part === '..' || part === '.'),
        )
    ) {
        throw new TypeError('simulation.roots에는 저장소 안의 실제 디렉터리 경로를 지정하세요.');
    }
    if (!Array.isArray(forbidden) || forbidden.some((pattern) => typeof pattern !== 'string')) {
        throw new TypeError('simulation.forbidden에는 프로젝트 상대 glob 목록을 지정하세요.');
    }
    return { files: roots.map((root) => root + '/**/*.{js,mjs,cjs}'), forbidden };
}

const noAmbientTime = rule(
    '결정론 코드에서 숨은 시계와 난수를 읽지 않습니다',
    {
        useInput:
            '{{api}} 사용 금지. 의도: 같은 입력은 롤백·리플레이에서 같은 결과를 내야 합니다. 해결: 호출자가 준 틱 시간 또는 시드 RNG를 사용하세요.',
    },
    (context) => ({
        MemberExpression(node) {
            const object = node.object;
            let name = object.name;
            let global = name;
            if (
                object.type === 'MemberExpression' &&
                ['globalThis', 'window', 'self'].includes(object.object.name)
            ) {
                global = object.object.name;
                name = property(object);
            }
            const map = { Math: ['random'], Date: ['now'], performance: ['now'] };
            if (!Object.hasOwn(map, name) || !map[name].includes(property(node))) return;
            for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
                if (scope.set.get(global)?.defs.length) return;
            }
            context.report({
                node,
                messageId: 'useInput',
                data: { api: name + '.' + property(node) },
            });
        },
        'NewExpression[callee.name="Date"]'(node) {
            if (node.arguments.length !== 0) return;
            for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper)
                if (scope.set.get('Date')?.defs.length) return;
            context.report({
                node,
                messageId: 'useInput',
                data: { api: 'new Date()' },
            });
        },
    }),
);

const noInline = rule(
    '소스 주석으로 린트를 끄지 않습니다',
    {
        config: '인라인 ESLint 설정 금지. 의도: 같은 검사가 모두에게 적용돼야 합니다. 해결: 코드를 수정하거나 사유를 적어 공용 설정의 좁은 예외를 리뷰하세요.',
    },
    (context) => ({
        Program() {
            for (const comment of context.sourceCode.getAllComments()) {
                if (/^\s*eslint(?=\s|-(?:disable|enable)\b|$)/u.test(comment.value))
                    context.report({ loc: comment.loc, messageId: 'config' });
            }
        },
    }),
);

const noSilentCatch = rule(
    '실패를 조용히 삼키지 않습니다',
    {
        empty: '이유 없는 빈 catch. 의도: 실패가 화면 멈춤이나 상태 손실로 숨지 않게 합니다. 해결: 복구·보고하거나 의도적으로 무시하는 이유를 catch 안에 적으세요.',
    },
    (context) => ({
        CatchClause(node) {
            if (
                !node.body.body.length &&
                !context.sourceCode
                    .getCommentsInside(node.body)
                    .some((comment) => comment.value.trim())
            )
                context.report({ node, messageId: 'empty' });
        },
    }),
);

// GameKit 고정은 버전 태그(`0.69.2`, v 없음)로만 한다. 커밋 해시로 고정하면
// 몇 버전인지 읽을 수 없다. importmap(index.html)과 lock 파일은 run.mjs가 검사한다.
const hashPinPattern =
    /(?:cdn\.jsdelivr\.net\/gh\/[^\s'"@]+|bloom-gamekit)@([0-9a-f]{7,40})\b/gu;
const noHashPin = rule(
    'GameKit을 커밋 해시로 고정하지 않습니다',
    {
        hashPin:
            'GameKit 해시 고정({{hash}}) 금지. 의도: 고정된 버전이 읽혀야 합니다. 해결: 버전 태그(예: @0.69.2)로 바꾸세요. 생성 도구는 GameKit의 project/gamekit-pin.mjs입니다.',
    },
    (context) => {
        const check = (node, text) => {
            for (const match of String(text).matchAll(hashPinPattern))
                context.report({ node, messageId: 'hashPin', data: { hash: match[1] } });
        };
        return {
            Literal(node) {
                if (typeof node.value === 'string') check(node, node.value);
            },
            TemplateLiteral(node) {
                for (const quasi of node.quasis) check(quasi, quasi.value.cooked ?? '');
            },
        };
    },
);

// VectorContext/VectorRenderer의 텍스트 API는 생성자에 glyphAtlas를 넘겨야 동작한다.
// 아틀라스 없이 만든 인스턴스에 fillText 등을 부르면 런타임에 throw하므로 린트에서 먼저 잡는다.
// Canvas2D ctx.fillText와 출처를 알 수 없는 수신자는 건드리지 않는다(오탐 방지).
// 다른 파일에서 만든 인스턴스를 넘겨받는 경우와 비동기 폰트 로더 준비 여부는 정적으로
// 증명할 수 없어 런타임 throw가 최후 방어선으로 남는다.
const textMethods = new Set(['fillText', 'strokeText', 'measureText']);
const vectorConstructors = new Set(['VectorContext', 'VectorRenderer']);
const requireGlyphAtlas = rule(
    '벡터 텍스트 API는 글리프 아틀라스를 설정한 인스턴스에서만 사용합니다',
    {
        missing:
            '{{api}} 사용 전에 글리프 아틀라스가 필요합니다. 의도: 아틀라스 없는 VectorContext/VectorRenderer의 텍스트 호출은 런타임에 throw해 프레임을 죽입니다. 해결: new VectorContext(device, { glyphAtlas })처럼 생성자에 glyphAtlas를 넘기세요. FontAssetLoader로 만든 아틀라스도 됩니다. 설정 방법은 GameKit rendering README의 GlyphAtlas 절을 보세요.',
    },
    (context) => {
        const source = context.sourceCode;
        const imported = new Map(); // local name -> imported name ('*' for namespace)
        const variableStates = new Map(); // scope variable -> Set<'missing'|'present'|'unknown'>
        const memberStates = new Map(); // 'this.ctx' style chain -> Set of states
        const calls = [];

        const resolveVariable = (node) => {
            for (let scope = source.getScope(node); scope; scope = scope.upper) {
                const variable = scope.set.get(node.name);
                if (variable) return variable;
            }
            return null;
        };
        const addState = (map, key, state) => {
            if (!map.has(key)) map.set(key, new Set());
            map.get(key).add(state);
        };
        const isMissingOnly = (states) => states?.size === 1 && states.has('missing');

        function constructorState(node) {
            // Returns 'missing' | 'present' | 'unknown' for a vector construction, else null.
            if (node?.type !== 'NewExpression') return null;
            const callee = node.callee;
            let api = null;
            if (callee.type === 'Identifier') {
                const variable = resolveVariable(callee);
                const def = variable?.defs[0];
                if (
                    def?.type === 'ImportBinding' &&
                    vectorConstructors.has(exportedName(def.node.imported))
                )
                    api = exportedName(def.node.imported);
                else if (!variable && vectorConstructors.has(callee.name)) api = null;
            } else if (
                callee.type === 'MemberExpression' &&
                callee.object.type === 'Identifier' &&
                imported.get(callee.object.name) === '*' &&
                vectorConstructors.has(property(callee))
            ) {
                api = property(callee);
            }
            if (!api) return null;
            const options = node.arguments[1];
            if (!options) return 'missing';
            if (options.type !== 'ObjectExpression') return 'unknown';
            let state = 'missing';
            for (const part of options.properties) {
                if (part.type === 'SpreadElement') return 'unknown';
                const key = part.computed ? part.key.value : exportedName(part.key);
                if (key !== 'glyphAtlas') continue;
                const value = part.value;
                const empty =
                    (value.type === 'Literal' && value.value === null) ||
                    (value.type === 'Identifier' && value.name === 'undefined');
                state = empty ? 'missing' : 'present';
            }
            return state;
        }

        function memberKey(node) {
            // Textual chain for this.ctx / game.ctx style receivers; null when not traceable.
            const parts = [];
            for (let current = node; current; current = current.object) {
                if (current.type === 'ThisExpression') {
                    parts.unshift('this');
                    return parts.join('.');
                }
                if (current.type === 'Identifier') {
                    parts.unshift(current.name);
                    return parts.join('.');
                }
                if (current.type !== 'MemberExpression' || current.computed) return null;
                parts.unshift(current.property.name);
            }
            return null;
        }

        function receiverState(node) {
            const direct = constructorState(node);
            if (direct) return direct;
            if (node.type === 'Identifier') {
                const variable = resolveVariable(node);
                const states = variable && variableStates.get(variable);
                return isMissingOnly(states) ? 'missing' : null;
            }
            if (node.type === 'MemberExpression') {
                const key = memberKey(node);
                if (key && isMissingOnly(memberStates.get(key))) return 'missing';
                // context.vector is the VectorRenderer sharing the context's atlas.
                if (property(node) === 'vector') return receiverState(node.object);
            }
            return null;
        }

        function bind(target, value) {
            const state = constructorState(value);
            if (state) {
                if (target.type === 'Identifier') {
                    const variable = resolveVariable(target);
                    if (variable) addState(variableStates, variable, state);
                } else if (target.type === 'MemberExpression') {
                    const key = memberKey(target);
                    if (key) addState(memberStates, key, state);
                }
                return;
            }
            // Alias of a traced variable/member inherits its states.
            if (value?.type === 'Identifier' && target.type === 'Identifier') {
                const from = resolveVariable(value);
                const to = resolveVariable(target);
                const states = from && variableStates.get(from);
                if (to && states) for (const state of states) addState(variableStates, to, state);
            }
        }

        return {
            ImportDeclaration(node) {
                for (const specifier of node.specifiers) {
                    if (specifier.type === 'ImportNamespaceSpecifier')
                        imported.set(specifier.local.name, '*');
                    else if (specifier.type === 'ImportSpecifier')
                        imported.set(specifier.local.name, exportedName(specifier.imported));
                }
            },
            VariableDeclarator(node) {
                if (node.id.type === 'Identifier' && node.init) bind(node.id, node.init);
            },
            AssignmentExpression(node) {
                bind(node.left, node.right);
            },
            CallExpression(node) {
                const callee = node.callee;
                if (callee.type !== 'MemberExpression') return;
                const api = property(callee);
                if (textMethods.has(api)) calls.push({ node, receiver: callee.object, api });
            },
            'Program:exit'() {
                for (const { node, receiver, api } of calls)
                    if (receiverState(receiver) === 'missing')
                        context.report({ node, messageId: 'missing', data: { api } });
            },
        };
    },
);

// QLT-011: 콘텐츠 확장은 코딩 전에 spec/expansion-ladder.md 표가 있어야 한다.
// "콘텐츠 확장 작업"은 정적으로 확정할 수 없어, 린트 대상(기본은 변경 파일)에
// 콘텐츠 정의 경로의 파일이 들어온 경우로 판정한다. 판정 기준은 경로뿐이다:
// content·levels·stages·world·regions·maps·chapters·zones·areas 디렉터리 아래,
// 또는 content·level(s)·stage(s)·region(s)·chapter(s)·zone(s)로 시작하는 파일명.
// 기존 게임에 즉시 오류를 내지 않도록 경고로 시작한다. 사다리 표의 내용
// (예고·시각 델타 등)은 검사하지 않으며 루브릭·리뷰가 본다.
const contentDirectories = new Set([
    'content',
    'contents',
    'levels',
    'stages',
    'world',
    'regions',
    'maps',
    'chapters',
    'zones',
    'areas',
]);
const contentBasename = /^(?:content|levels?|stages?|regions?|chapters?|zones?)(?:[-_.]|$)/u;
const ladderExistsCache = new Map();

const requireExpansionLadder = rule(
    '콘텐츠 확장 전에 확장 사다리 표를 둡니다',
    {
        missing:
            '콘텐츠 정의 파일인데 spec/expansion-ladder.md가 없습니다. 의도: 콘텐츠 확장은 코딩 전에 단계마다 예고·해금 동사·시각 델타·새 결정·옛 공간 재해석을 표로 적어야 합니다(QLT-011). 해결: bloom-reference quality/templates/expansion-ladder.md 양식을 spec/expansion-ladder.md로 복사해 채우세요. 콘텐츠 확장이 아닌 작업이면 이 경고는 무시해도 됩니다.',
    },
    (context) => ({
        Program(node) {
            const path = normalizedPath(relative(context.cwd, context.filename));
            const segments = path.split('/');
            const isContent =
                segments.slice(0, -1).some((segment) => contentDirectories.has(segment)) ||
                contentBasename.test(segments.at(-1));
            if (!isContent) return;
            if (!ladderExistsCache.has(context.cwd))
                ladderExistsCache.set(
                    context.cwd,
                    existsSync(join(context.cwd, 'spec', 'expansion-ladder.md')),
                );
            if (!ladderExistsCache.get(context.cwd)) context.report({ node, messageId: 'missing' });
        },
    }),
);

function ownedPublicApi(legacy) {
    return rule(
        '공개 도메인 동작에 소유자를 드러냅니다',
        {
            owner: '독립 공개 함수 {{name}}. 의도: 호출부에서 동작과 상태의 소유자를 식별합니다. 해결: 무상태는 Domain.action(), 앱 공유 상태는 Service.instance().action(), 월드별 상태는 객체 메서드를 사용하세요.',
        },
        (context) => ({
            'Program:exit'(node) {
                const bindings = new Map(topLevelBindings(node.body));
                const seen = new Set();
                function resolveFunction(value) {
                    seen.clear();
                    while (value?.type === 'Identifier' && !seen.has(value.name)) {
                        seen.add(value.name);
                        value = bindings.get(value.name);
                    }
                    return isFunction(value);
                }
                const check = (value, name, where) => {
                    if (resolveFunction(value) && !legacy.has(name))
                        context.report({ node: where, messageId: 'owner', data: { name } });
                };
                for (const item of node.body) {
                    if (item.type === 'ExportDefaultDeclaration') {
                        check(item.declaration, 'default', item);
                    } else if (item.type === 'ExportNamedDeclaration') {
                        for (const [name, value] of topLevelBindings([item]))
                            check(value, name, item);
                        if (!item.source)
                            for (const specifier of item.specifiers)
                                check(specifier.local, exportedName(specifier.exported), specifier);
                    }
                }
            },
        }),
    );
}

const preloadConstructors = new Set([
    'Audio',
    'AudioContext',
    'webkitAudioContext',
    'Image',
    'XMLHttpRequest',
    'Texture',
    'CanvasTexture',
    'DataTexture',
    'DataArrayTexture',
    'DepthTexture',
    'CubeTexture',
    'CompressedTexture',
    'VideoTexture',
    'WebGLRenderTarget',
    'WebGLArrayRenderTarget',
    'WebGLCubeRenderTarget',
    'Loader',
    'FileLoader',
    'ImageLoader',
    'ImageBitmapLoader',
    'TextureLoader',
    'CubeTextureLoader',
    'AudioLoader',
    'GLTFLoader',
    'RGBELoader',
    'KTX2Loader',
]);
const preloadMethods = new Set(['decodeAudioData', 'loadAsync', 'initTexture', 'compileAsync']);
const preloadGlobals = new Set([
    'Audio',
    'AudioContext',
    'webkitAudioContext',
    'Image',
    'XMLHttpRequest',
    'fetch',
    'createImageBitmap',
]);

function preloadName(node) {
    return node.type === 'MemberExpression' ? property(node) : node.name;
}

function noDirectPreload(allowed) {
    return rule(
        '전투 코드가 준비된 자원만 사용하게 합니다',
        {
            direct: '{{api}} 직접 호출·할당 금지. 의도: 플레이 중 첫 로딩과 GPU·오디오 초기화를 막습니다. 해결: 로딩 단계의 프리로드 등록 경로에서 준비하고 전투에는 준비된 자원을 전달하세요.',
        },
        (context) => {
            const filename = normalizedPath(relative(context.cwd, context.filename));
            function check(node, api) {
                const owner = context.sourceCode.getAncestors(node).findLast(isFunction);
                if (
                    owner?.id &&
                    ['Program', 'ExportNamedDeclaration'].includes(owner.parent.type) &&
                    allowed[filename]?.[owner.id.name]?.includes(api)
                )
                    return;
                context.report({ node, messageId: 'direct', data: { api } });
            }
            return {
                ImportExpression: (node) => check(node, 'import()'),
                ImportSpecifier(node) {
                    const api = exportedName(node.imported);
                    if (preloadConstructors.has(api)) check(node, api);
                },
                'VariableDeclarator[id.type="ObjectPattern"]'(node) {
                    for (const part of node.id.properties) {
                        if (
                            part.type !== 'Property' ||
                            (part.computed && part.key.type !== 'Literal')
                        )
                            continue;
                        const api = exportedName(part.key);
                        if (
                            preloadConstructors.has(api) ||
                            preloadMethods.has(api) ||
                            (['window', 'self', 'globalThis'].includes(node.init?.name) &&
                                preloadGlobals.has(api))
                        )
                            check(part, api);
                    }
                },
                MemberExpression(node) {
                    const api = preloadName(node);
                    if (
                        preloadConstructors.has(api) ||
                        preloadMethods.has(api) ||
                        (['window', 'self', 'globalThis'].includes(node.object.name) &&
                            preloadGlobals.has(api))
                    )
                        check(node, api);
                },
                'Program:exit'(node) {
                    // Unresolved or configured globals appear in scope references; local homonyms do not.
                    const scope = context.sourceCode.getScope(node);
                    const references = [
                        ...scope.through,
                        ...scope.variables
                            .filter((variable) => !variable.defs.length)
                            .flatMap((variable) => variable.references),
                    ];
                    for (const { identifier } of new Map(
                        references.map((ref) => [ref.identifier, ref]),
                    ).values()) {
                        if (preloadGlobals.has(identifier.name)) check(identifier, identifier.name);
                    }
                },
            };
        },
    );
}

// These constructors create visible resources whose first use can allocate in the renderer.
const presentationConstructor =
    /^(?:Mesh|InstancedMesh|SkinnedMesh|BatchedMesh|Line|LineLoop|LineSegments|Points|Sprite|(?:[A-Z]\w*)?(?:Geometry|Material))$/u;
const domFactories = new Set(['createElement', 'createElementNS', 'insertAdjacentHTML']);
const htmlProperties = new Set(['innerHTML', 'outerHTML']);

function registeredFactory(owner) {
    const call = owner?.parent;
    return (
        call?.type === 'CallExpression' &&
        call.callee.type === 'MemberExpression' &&
        preloadName(call.callee) === 'registerFactory' &&
        call.callee.object.name === 'preload' &&
        call.arguments[1] === owner &&
        typeof call.arguments[0]?.value === 'string' &&
        Boolean(call.arguments[0].value.trim())
    );
}

function importedConstructor(context, name, node) {
    for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
        const variable = scope.set.get(name);
        if (!variable) continue;
        const imported = variable.defs[0]?.node?.imported;
        return imported ? exportedName(imported) : name;
    }
    return name;
}

function presentationFingerprint(source, node, api, owner) {
    const boundary = owner?.id?.name ?? owner?.parent?.key?.name ?? owner?.type ?? 'module';
    const tokens = source.getTokens(node).map(({ value }) => value);
    return createHash('sha256')
        .update(JSON.stringify([api, boundary, tokens]))
        .digest('hex')
        .slice(0, 20);
}

function noUnregisteredPresentation(legacySites) {
    return rule(
        '전투 렌더와 UI는 준비된 표현 자원을 소비합니다',
        {
            unregistered:
                '{{api}} 미등록 표현 자원. 의도: 첫 표시 때 GPU·DOM 준비가 일어나지 않아야 합니다. 해결: preload.registerFactory(고정 키, 생성 함수, 준비 작업)에서 만들고 반환된 읽기 함수로 사용하세요. [preload-site:{{site}}]',
        },
        (context) => {
            const path = normalizedPath(relative(context.cwd, context.filename));
            const legacy = { ...legacySites[path] };
            const source = context.sourceCode;
            function check(node, api) {
                const owner = source.getAncestors(node).findLast(isFunction);
                if (registeredFactory(owner)) return;
                const site = presentationFingerprint(source, node, api, owner);
                if (Object.hasOwn(legacy, site) && legacy[site] > 0) {
                    legacy[site]--;
                    return;
                }
                context.report({ node, messageId: 'unregistered', data: { api, site } });
            }
            return {
                NewExpression(node) {
                    if (node.callee.type !== 'Identifier') return;
                    const api = importedConstructor(context, node.callee.name, node);
                    if (presentationConstructor.test(api)) check(node, api);
                },
                MemberExpression(node) {
                    const api = preloadName(node);
                    if (presentationConstructor.test(api) || domFactories.has(api))
                        check(node.parent.callee === node ? node.parent : node, api);
                },
                'VariableDeclarator[id.type="ObjectPattern"]'(node) {
                    for (const part of node.id.properties) {
                        if (
                            part.type !== 'Property' ||
                            (part.computed && part.key.type !== 'Literal')
                        )
                            continue;
                        const api = exportedName(part.key);
                        if (presentationConstructor.test(api) || domFactories.has(api))
                            check(part, api);
                    }
                },
                AssignmentExpression(node) {
                    if (node.left.type !== 'MemberExpression') return;
                    const api = preloadName(node.left);
                    if (htmlProperties.has(api)) check(node, api);
                },
            };
        },
    );
}

export function bloomLint({
    files,
    simulation = [],
    browser = [],
    ownedApi = [],
    data = [],
    legacy = [],
    moduleAliases = {},
    preload = null,
    presentation = null,
}) {
    const sim = simulationProfiles(simulation);
    const aliases = Object.entries(moduleAliases).sort(([a], [b]) => b.length - a.length);
    const plugin = {
        rules: {
            'no-inline-config': noInline,
            'no-silent-catch': noSilentCatch,
            'no-hash-pin': noHashPin,
            'require-glyph-atlas': requireGlyphAtlas,
            'require-expansion-ladder': requireExpansionLadder,
            'no-ambient-time': noAmbientTime,
            'no-direct-preload': noDirectPreload(preload?.allow ?? {}),
            'no-unregistered-presentation': noUnregisteredPresentation(presentation?.legacy ?? {}),
            'core-boundary': boundary({
                roots: ['src/ui', 'server'],
                patterns: sim.forbidden,
                aliases,
            }),
            'browser-boundary': boundary({ roots: ['server'], aliases }),
            'owned-public-api': ownedPublicApi(new Set(legacy)),
        },
    };
    return [
        {
            ignores: [
                '**/vendor/**',
                '**/third_party/**',
                '**/node_modules/**',
                '**/dist/**',
                '**/_site/**',
                '**/*.min.js',
                '**/*.generated.js',
                '**/*.gen.js',
            ],
        },
        {
            files,
            plugins: { bloom: plugin, sonarjs },
            linterOptions: { noInlineConfig: true },
            rules: {
                'bloom/no-inline-config': 'error',
                'bloom/no-silent-catch': 'error',
                'bloom/no-hash-pin': 'error',
                'bloom/require-glyph-atlas': 'error',
                // 콘텐츠 확장 판정이 경로 기반 추정이라 경고로 시작한다(QLT-011).
                'bloom/require-expansion-ladder': 'warn',
                'sonarjs/cognitive-complexity': ['error', 15],
            },
        },
        {
            files,
            ignores: data,
            rules: {
                'max-lines': ['error', { max: 500, skipBlankLines: true, skipComments: true }],
                'max-lines-per-function': [
                    'error',
                    { max: 80, skipBlankLines: true, skipComments: true },
                ],
            },
        },
        ...(preload?.files.length
            ? [
                  {
                      files: preload.files,
                      rules: { 'bloom/no-direct-preload': 'error' },
                  },
              ]
            : []),
        ...(presentation?.files.length
            ? [
                  {
                      files: presentation.files,
                      rules: { 'bloom/no-unregistered-presentation': 'error' },
                  },
              ]
            : []),
        ...(browser.length
            ? [{ files: browser, rules: { 'bloom/browser-boundary': 'error' } }]
            : []),
        ...(sim.files.length
            ? [
                  {
                      files: sim.files,
                      rules: {
                          'bloom/no-ambient-time': 'error',
                          'bloom/core-boundary': 'error',
                          'bloom/browser-boundary': 'off',
                      },
                  },
              ]
            : []),
        ...(ownedApi.length
            ? [{ files: ownedApi, rules: { 'bloom/owned-public-api': 'error' } }]
            : []),
    ];
}

export function explainLint(results, cwd) {
    return results.flatMap((result) =>
        result.messages
            // Our rule reports the disable comment itself with an actionable message.
            .filter((item) => item.ruleId !== null || !item.message.includes('noInlineConfig'))
            .map((item) => {
                const tag = item.severity === 2 ? '오류' : '경고';
                const reason = reasons[item.ruleId];
                return [
                    result.filePath.startsWith(cwd + sep)
                        ? result.filePath.slice(cwd.length + 1)
                        : result.filePath,
                    `:${item.line ?? 1}:${item.column ?? 1} [${tag} ${item.ruleId ?? 'parse'}] `,
                    item.message,
                    reason ? ' | ' + reason : '',
                ].join('');
            }),
    );
}
