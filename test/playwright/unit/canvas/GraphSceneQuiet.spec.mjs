/**
 * @file test/playwright/unit/canvas/GraphSceneQuiet.spec.mjs
 * @summary Pins that a `Neo.canvas.GraphScene` draws only for a change, and that `getStats()` counts exactly what
 * crossed the GL boundary: frames, uploads, uploaded bytes and draw calls. One table names each situation with its
 * expected counts — one window, two windows, a window dragged, a window hidden, time wound and arrived, a flight
 * finished, a context lost and restored — and a parity arm holds the counters to an independently recording GL.
 */

import {setup} from '../../setup.mjs';

setup({appConfig: {name: 'CanvasGraphSceneQuietTest'}});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../src/Neo.mjs';
import * as core      from '../../../../src/core/_export.mjs';
import GraphScene     from '../../../../src/canvas/GraphScene.mjs';
import SharedCanvas   from '../../../../src/app/SharedCanvas.mjs';

/**
 * Three nodes, two edges and one path through all of them: an arrival uploads 8 buffers totalling 1120 bytes, and
 * each frame issues 4 draw calls (edges, path, beads, nodes).
 * @type {Object}
 */
const SCENE_A = {
    edges    : [0, 1,  1, 2],
    paths    : [[0, 1, 2]],
    positions: [0, 0, 0,  1, 0, 0,  2, 0, 0]
};

/**
 * Four nodes, three edges and one path: the larger scene a hidden window receives before it returns.
 * @type {Object}
 */
const SCENE_B = {
    edges    : [0, 1,  1, 2,  2, 3],
    paths    : [[0, 1, 2, 3]],
    positions: [0, 0, 0,  1, 0, 0,  2, 0, 0,  3, 0, 0]
};

/**
 * @summary A WebGL2 stand-in that records every upload and draw it receives, independent of the renderer's own
 * counters: `bufferData`, `texImage2D` and `texSubImage2D` tally uploads and bytes, `drawArrays` and
 * `drawElements` tally draw calls.
 * @returns {{drawCalls: Number, gl: Object, uploads: Number, uploadedBytes: Number}}
 */
function createRecordingGl() {
    const
        records = {drawCalls: 0, uploads: 0, uploadedBytes: 0},
        canvas  = {height: 200, width: 400},
        target  = {
            ARRAY_BUFFER        : 1,
            BLEND               : 2,
            BLEND_DST_ALPHA     : 3,
            BLEND_DST_RGB       : 4,
            BLEND_SRC_ALPHA     : 5,
            BLEND_SRC_RGB       : 6,
            COLOR_BUFFER_BIT    : 8,
            COMPILE_STATUS      : 9,
            DEPTH_TEST          : 10,
            DYNAMIC_DRAW        : 11,
            ELEMENT_ARRAY_BUFFER: 12,
            FLOAT               : 13,
            FRAGMENT_SHADER     : 14,
            LINE_STRIP          : 16,
            LINES               : 17,
            LINK_STATUS         : 18,
            MAX_TEXTURE_SIZE    : 19,
            MAX_VIEWPORT_DIMS   : 20,
            ONE                 : 21,
            ONE_MINUS_SRC_ALPHA : 22,
            POINTS              : 23,
            RENDERER            : 24,
            STATIC_DRAW         : 25,
            TEXTURE0            : 26,
            TEXTURE_2D          : 27,
            TRIANGLES           : 28,
            UNSIGNED_INT        : 32,
            UNSIGNED_BYTE       : 33,
            VERTEX_SHADER       : 34,
            canvas,

            bufferData(t, data) {
                records.uploads++;
                records.uploadedBytes += data.byteLength
            },
            drawArrays() {
                records.drawCalls++
            },
            drawElements() {
                records.drawCalls++
            },
            getExtension: () => null,
            getParameter(parameter) {
                if (parameter === target.MAX_VIEWPORT_DIMS) return [4096, 4096];
                if (parameter === target.MAX_TEXTURE_SIZE) return 2048;
                if (parameter === target.RENDERER) return 'Recording Renderer';
                return 4096
            },
            getProgramInfoLog  : () => '',
            getProgramParameter: () => true,
            getShaderInfoLog   : () => '',
            getShaderParameter : () => true,
            getUniformLocation : (program, name) => name,
            texImage2D(...args) {
                // the canvas-source form ends in a source, the empty form carries width and height in slots 3 and 4
                let bytes = typeof args[args.length - 1] === 'object' && args[args.length - 1]
                    ? args[args.length - 1].width * args[args.length - 1].height * 4
                    : args[3] * args[4] * 4;

                records.uploads++;
                records.uploadedBytes += bytes
            },
            texSubImage2D(t, level, x, y, width, height) {
                records.uploads++;
                records.uploadedBytes += width * height * 4
            }
        };

    const gl = new Proxy(target, {
        get(t, key) {
            if (key in t) {
                return t[key]
            }

            if (['createBuffer', 'createProgram', 'createShader', 'createTexture', 'createVertexArray'].includes(key)) {
                return () => ({})
            }

            return () => {}
        }
    });

    return Object.assign(records, {gl})
}

/**
 * @summary Creates a renderer on a fresh recording context, paused so no timer runs until the row starts one.
 * @param {Object[]} created Collects the renderer for teardown
 * @returns {{recorder: Object, renderer: GraphScene}}
 */
function mount(created) {
    const
        recorder = createRecordingGl(),
        renderer = Neo.create(GraphScene);

    created.push(renderer);

    renderer.isPaused = true;
    renderer.context  = recorder.gl;
    renderer.initGl();
    renderer.updateSize({width: 400, height: 200, devicePixelRatio: 1});

    return {recorder, renderer}
}

/**
 * @summary Renders one frame at a controlled clock, without letting the renderer's own timer run it, and reports
 * whether the frame asked for another.
 * @param {GraphScene} renderer
 * @param {Number} now The frame's clock in milliseconds
 * @returns {Boolean}
 */
function drawAt(renderer, now) {
    const original = performance.now;

    performance.now = () => now;

    let owed;

    renderer.isPaused = false;

    try {
        renderer.render();
        owed = renderer.animationId !== null
    } finally {
        renderer.isPaused = true;
        clearTimeout(renderer.animationId);
        renderer.animationId = null;
        performance.now = original
    }

    return owed
}

/**
 * @summary The count columns the table compares.
 * @param {Object} stats From `renderer.getStats()`
 * @returns {{drawCalls: Number, frames: Number, owed: Boolean, uploadedBytes: Number, uploads: Number}}
 */
function project(stats) {
    return {
        drawCalls    : stats.drawCalls,
        frames       : stats.frames,
        owed         : stats.owed,
        uploadedBytes: stats.uploadedBytes,
        uploads      : stats.uploads
    }
}

/**
 * @summary Waits for the renderer's owed frame to draw, then reads its projected counts.
 * @param {GraphScene} renderer
 * @returns {Promise<Object>}
 */
async function settled(renderer) {
    await expect.poll(() => renderer.getStats().frames, {message: 'the owed frame draws'}).toBeGreaterThan(0);
    await expect.poll(() => renderer.getStats().owed, {message: 'the drawn frame settles'}).toBe(false);

    return project(renderer.getStats())
}

/**
 * The single table: per situation, its expected counts, read through `getStats()`. Each row runs on its own fresh
 * renderer(s), so a count never carries over from the row before.
 * @type {Array<{expected: Object, run: Function, situation: String}>}
 */
const table = [{
    situation: 'one window requests one frame for one change',
    expected : {drawCalls: 4, frames: 1, owed: false, uploadedBytes: 1120, uploads: 8},
    async run(created) {
        const {renderer} = mount(created);

        renderer.isPaused = false;
        renderer.setScene(SCENE_A);
        // a frame already owed is not doubled
        renderer.requestFrame();
        renderer.requestFrame();

        return settled(renderer)
    }
}, {
    situation: 'two windows keep their own counts; a drag draws only in the one dragged',
    expected : {
        first : {drawCalls: 8, frames: 2, owed: false, uploadedBytes: 1120, uploads: 8},
        second: {drawCalls: 4, frames: 1, owed: false, uploadedBytes: 1120, uploads: 8}
    },
    async run(created) {
        const {renderer: first}  = mount(created),
              {renderer: second} = mount(created);

        first.isPaused  = false;
        second.isPaused = false;
        first.setScene(SCENE_A);
        second.setScene(SCENE_A);

        await settled(first);
        await settled(second);

        first.updateMouseState({button: 0, buttons: 1, down: true, x: 10, y: 10});
        first.updateMouseState({buttons: 1, x: 50, y: 30});

        return {first: await settled(first), second: project(second.getStats())}
    }
}, {
    situation: 'a window dragged draws one frame per drag without uploading again',
    expected : {drawCalls: 8, frames: 2, owed: false, uploadedBytes: 1120, uploads: 8},
    async run(created) {
        const {renderer} = mount(created);

        renderer.isPaused = false;
        renderer.setScene(SCENE_A);
        await settled(renderer);

        renderer.updateMouseState({button: 0, buttons: 1, down: true, x: 10, y: 10});
        renderer.updateMouseState({buttons: 1, x: 30, y: 20});
        renderer.updateMouseState({buttons: 1, x: 50, y: 30});

        return settled(renderer)
    }
}, {
    situation: 'a hidden window owes no frame, and shows the current state when it returns',
    expected : {drawCalls: 8, frames: 2, owed: false, uploadedBytes: 2784, uploads: 16},
    async run(created) {
        const {renderer} = mount(created);

        renderer.isPaused = false;
        renderer.setScene(SCENE_A);
        await settled(renderer);

        // a pending frame a hidden window had already asked for is cancelled, never drawn while hidden
        renderer.isPaused = false;
        renderer.requestFrame();
        expect(renderer.getStats().owed, 'the change asked for a frame').toBe(true);

        renderer.pause();
        expect(renderer.getStats().owed, 'a paused window owes no frame').toBe(false);

        renderer.setScene(SCENE_B);
        expect(renderer.getStats().owed, 'a change while hidden still owes no frame').toBe(false);
        expect(renderer.getStats().frames, 'and draws nothing while hidden').toBe(1);

        renderer.resume();

        const counts = await settled(renderer);

        expect(renderer.getStats().counts.nodes, 'the frame shown on return is the current scene').toBe(4);

        // returning with nothing changed draws nothing
        renderer.pause();
        renderer.resume();
        expect(renderer.getStats().owed, 'a resume with nothing changed owes no frame').toBe(false);
        expect(renderer.getStats().frames, 'and draws none').toBe(2);

        return counts
    }
}, {
    situation: 'time wound and arrived draws one frame without uploading',
    expected : {drawCalls: 8, frames: 2, owed: false, uploadedBytes: 1120, uploads: 8},
    async run(created) {
        const {renderer} = mount(created);

        renderer.setScene(SCENE_A);
        drawAt(renderer, 0);

        renderer.setTime(1);
        renderer.setTime(2);
        expect(drawAt(renderer, 10), 'the arrived moment owes no further frame').toBe(false);

        return project(renderer.getStats())
    }
}, {
    situation: 'a finished flight draws no frame after it lands',
    expected : {drawCalls: 12, frames: 3, owed: false, uploadedBytes: 1120, uploads: 8},
    async run(created) {
        const {renderer} = mount(created);

        renderer.setScene(SCENE_A);
        drawAt(renderer, 0);

        renderer.flyTo({index: 1, duration: 100});

        expect(drawAt(renderer, 1000), 'a flight under way owes the next frame').toBe(true);
        expect(drawAt(renderer, 1100), 'the landing frame owes none').toBe(false);
        expect(renderer.getStats().flying, 'the flight finished').toBe(false);
        expect([...renderer.camera.target], 'on its node').toEqual([1, 0, 0]);

        return project(renderer.getStats())
    }
}, {
    situation: 'a lost context draws nothing and a restored one uploads again and draws once',
    expected : {drawCalls: 8, frames: 2, owed: false, uploadedBytes: 2240, uploads: 16},
    async run(created) {
        const {renderer} = mount(created);

        renderer.setScene(SCENE_A);
        drawAt(renderer, 0);

        renderer.onContextLost({preventDefault() {}});

        expect(renderer.getStats().contextLost).toBe(true);
        expect(renderer.getStats().surfaces, 'no uploaded surface while lost').toBeUndefined();
        expect(renderer.getStats().uploaded, 'nothing uploaded while lost').toBeNull();
        expect(renderer.getStats().owed, 'a lost context owes no frame').toBe(false);
        expect(renderer.getStats().frames, 'and draws none').toBe(1);

        renderer.onContextRestored();
        expect(drawAt(renderer, 10), 'the restored context draws once and rests').toBe(false);

        return project(renderer.getStats())
    }
}];

test.describe('Neo.canvas.GraphScene — rests quiet, measured through getStats()', () => {
    let created;

    test.beforeEach(() => {
        created = []
    });

    test.afterEach(() => {
        for (const renderer of created) {
            renderer.isPaused = true;
            clearTimeout(renderer.animationId);
            renderer.animationId = null;

            if (!renderer.isDestroyed) {
                renderer.destroy()
            }
        }
    });

    for (const row of table) {
        test(row.situation, async () => {
            expect(await row.run(created)).toEqual(row.expected)
        })
    }

    test('the counters equal what the recording GL actually received', () => {
        const {recorder, renderer} = mount(created);

        renderer.setScene({...SCENE_A, clusters: [7, 7, 9], sizes: [4, 4, 4]});
        renderer.setFocus({nodes: [0]});
        drawAt(renderer, 0);
        drawAt(renderer, 16);

        const stats = renderer.getStats();

        expect({drawCalls: stats.drawCalls, uploadedBytes: stats.uploadedBytes, uploads: stats.uploads}).toEqual({
            drawCalls    : recorder.drawCalls,
            uploadedBytes: recorder.uploadedBytes,
            uploads      : recorder.uploads
        });
        expect(stats.drawCalls, 'two frames drew').toBe(8)
    });

    test('a hidden window\'s SharedCanvas host pauses its renderer and resumes it on return', () => {
        const {renderer: quiet} = mount(created),
              remote            = {pause() {quiet.pause()}, resume() {quiet.resume()}, setTheme() {}},
              listeners         = [];

        Neo.apps['quiet-window'] = {
            fire(name, data) {listeners.filter(entry => entry.name === name).forEach(entry => entry.fn.call(entry.scope, data))},
            on(name, fn, scope) {listeners.push({fn, name, scope})},
            un(name, fn, scope) {
                const index = listeners.findIndex(entry => entry.name === name && entry.fn === fn && entry.scope === scope);

                index > -1 && listeners.splice(index, 1)
            }
        };

        Neo.ns('Neo.test.quiet', true).Renderer = remote;

        const host = Neo.create(SharedCanvas, {rendererClassName: 'Neo.test.quiet.Renderer', windowId: 'quiet-window'});

        created.push(host);

        try {
            host.isCanvasReady = true;

            quiet.setScene(SCENE_A);
            quiet.isPaused = false;
            quiet.requestFrame();

            expect(quiet.getStats().owed, 'the change asked for a frame').toBe(true);

            const fireHidden = hidden => Neo.apps['quiet-window'].fire('visibilitychange', {hidden});

            fireHidden(true);
            expect(quiet.isPaused, 'a hidden window pauses its renderer').toBe(true);
            expect(quiet.getStats().owed, 'and cancels the frame it had asked for').toBe(false);

            fireHidden(false);
            expect(quiet.isPaused, 'a visible window resumes it').toBe(false);

            quiet.setScene(SCENE_B);
            fireHidden(true);
            expect(quiet.isPaused).toBe(true);
            expect(quiet.getStats().frames, 'nothing drew while hidden').toBe(0)
        } finally {
            delete Neo.apps['quiet-window'];
            host.isDestroyed || host.destroy()
        }
    })
});
