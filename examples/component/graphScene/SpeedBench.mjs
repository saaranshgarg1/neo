import GraphScene from '../../../src/canvas/GraphScene.mjs';

/**
 * Deterministic pseudo-random generator, so the speed page presents the same work on every visit.
 * @type {Function}
 */
const nextRandom = state => {
    state.seed = state.seed * 16807 % 2147483647;

    return state.seed / 2147483647
};

/**
 * The node and edge counts the speed page measures.
 * @type {Object}
 */
const sceneSize = {edges: 100000, nodes: 200000};

/**
 * Frames measured beyond the warmup, so the report rests on at least ninety GPU-completed frames.
 * @type {Number}
 */
const measuredFrames = 120;

/**
 * Frames drawn before measuring, so shader compilation and buffer uploads stay out of the result.
 * @type {Number}
 */
const warmupFrames = 10;

/**
 * @summary Runs a large `Neo.canvas.GraphScene` on the visitor's own GPU and reports median and 95th-percentile
 * frame times, the GPU's name, and a copyable result line. Every frame is fenced with `fenceSync` and waits until
 * the GPU has finished it; a run whose tab was hidden meanwhile refuses to report.
 *
 * @class Neo.examples.component.graphScene.SpeedBench
 * @extends Neo.core.Base
 */
class SpeedBench extends Neo.core.Base {
    static config = {
        /**
         * @member {String} className='Neo.examples.component.graphScene.SpeedBench'
         * @protected
         */
        className: 'Neo.examples.component.graphScene.SpeedBench'
    }

    /**
     * The canvas element the renderer draws into.
     * @member {HTMLCanvasElement|null} canvas=null
     * @protected
     */
    canvas = null
    /**
     * The copy button, disabled until a valid result exists.
     * @member {HTMLButtonElement|null} copyButton=null
     * @protected
     */
    copyButton = null
    /**
     * The result line shown on the page and copied to the clipboard.
     * @member {String} result=''
     * @protected
     */
    result = ''
    /**
     * The `Neo.canvas.GraphScene` drawing the measured scene.
     * @member {Neo.canvas.GraphScene|null} renderer=null
     * @protected
     */
    renderer = null
    /**
     * The run button.
     * @member {HTMLButtonElement|null} runButton=null
     * @protected
     */
    runButton = null
    /**
     * True while a measurement run is in flight.
     * @member {Boolean} running=false
     * @protected
     */
    running = false
    /**
     * The status line beneath the controls.
     * @member {HTMLElement|null} status=null
     * @protected
     */
    status = null
    /**
     * Monotonic token invalidating a superseded run.
     * @member {Number} token=0
     * @protected
     */
    token = 0
    /**
     * Whether the tab became hidden during the active run.
     * @member {Boolean} wasHidden=false
     * @protected
     */
    wasHidden = false

    /**
     * @param {Object} config
     * @param {String} [config.canvasId='canvas']
     * @param {String} [config.copyId='copy']
     * @param {String} [config.runId='run']
     * @param {String} [config.statusId='status']
     */
    construct(config = {}) {
        super.construct(config);

        let me = this;

        me.canvas     = document.getElementById(config.canvasId || 'canvas');
        me.copyButton = document.getElementById(config.copyId || 'copy');
        me.runButton  = document.getElementById(config.runId || 'run');
        me.status     = document.getElementById(config.statusId || 'status');

        me.onRunClick        = me.onRunClick.bind(me);
        me.onCopyClick       = me.onCopyClick.bind(me);
        me.onVisibilityChange = me.onVisibilityChange.bind(me);

        me.runButton?.addEventListener('click', me.onRunClick);
        me.copyButton?.addEventListener('click', me.onCopyClick);
        document.addEventListener('visibilitychange', me.onVisibilityChange)
    }

    /**
     * @summary Builds the deterministic 200,000-node, 100,000-edge scene.
     * @returns {Object} The scene payload `setScene` accepts
     */
    static buildScene() {
        let
            state                     = {seed: 7},
            {edges: edgeCount, nodes} = sceneSize,
            positions                 = new Float32Array(nodes * 3),
            colors                    = new Float32Array(nodes * 3),
            sizes                     = new Float32Array(nodes),
            edgePairs                 = new Uint32Array(edgeCount * 2);

        for (let node = 0; node < nodes; node++) {
            let
                x = nextRandom(state) * 4 - 2,
                y = nextRandom(state) * 4 - 2,
                z = nextRandom(state) * 4 - 2,
                t = node / nodes;

            positions[node * 3]     = x;
            positions[node * 3 + 1] = y;
            positions[node * 3 + 2] = z;
            colors[node * 3]        = 0.2 + 0.7 * t;
            colors[node * 3 + 1]    = 0.85 - 0.45 * t;
            colors[node * 3 + 2]    = 0.8 - 0.5 * t;
            sizes[node]             = 2 + 3 * nextRandom(state)
        }

        for (let edge = 0; edge < edgeCount; edge++) {
            edgePairs[edge * 2]     = Math.floor(nextRandom(state) * nodes);
            edgePairs[edge * 2 + 1] = Math.floor(nextRandom(state) * nodes)
        }

        return {colors, edges: edgePairs, positions, sizes}
    }

    /**
     * @summary Computes the median and 95th percentile of the frame times.
     * @param {Number[]} times Milliseconds per frame
     * @returns {{median: Number, p95: Number}}
     */
    static percentiles(times) {
        let sorted = [...times].sort((a, b) => a - b),
            middle = sorted.length >> 1,
            median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
            p95    = sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)];

        return {median, p95}
    }

    /**
     * @summary Copies the result line to the clipboard, or reports that the browser refused.
     * @returns {Promise<void>}
     * @protected
     */
    async onCopyClick() {
        let me = this;

        if (!me.result) {
            return
        }

        try {
            await navigator.clipboard.writeText(me.result);
            me.setStatus('Result copied to the clipboard.')
        } catch {
            me.setStatus('The browser blocked the copy. Select the result line and copy it manually.')
        }
    }

    /**
     * @summary Starts a fresh measurement run.
     * @returns {Promise<void>}
     * @protected
     */
    async onRunClick() {
        let me = this;

        if (me.running) {
            return
        }

        me.running = true;
        me.runButton && (me.runButton.disabled = true);
        me.copyButton && (me.copyButton.disabled = true);
        me.result = '';

        try {
            await me.run()
        } finally {
            me.running = false;
            me.runButton && (me.runButton.disabled = false)
        }
    }

    /**
     * @summary Marks the active run refused when the tab becomes hidden.
     * @protected
     */
    onVisibilityChange() {
        if (document.hidden || document.visibilityState === 'hidden') {
            this.wasHidden = true
        }
    }

    /**
     * @summary Tears the renderer and listeners down.
     * @param {...*} args Forwarded destroy arguments
     */
    destroy(...args) {
        let me = this;

        me.token++;
        me.runButton?.removeEventListener('click', me.onRunClick);
        me.copyButton?.removeEventListener('click', me.onCopyClick);
        document.removeEventListener('visibilitychange', me.onVisibilityChange);

        if (me.renderer && !me.renderer.isDestroyed) {
            me.renderer.destroy()
        }

        super.destroy(...args)
    }

    /**
     * @summary Waits for one GPU fence to complete without blocking the main thread.
     * @param {Object} gl The WebGL2 context
     * @param {WebGLSync} sync The fence to await
     * @returns {Promise<void>}
     * @protected
     */
    async awaitFence(gl, sync) {
        while (gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED) {
            await this.nextFrame()
        }
    }

    /**
     * @summary Waits for the next animation frame.
     * @returns {Promise<void>}
     * @protected
     */
    nextFrame() {
        return new Promise(resolve => requestAnimationFrame(() => resolve()))
    }

    /**
     * @summary Reports a status line on the page.
     * @param {String} text
     * @protected
     */
    setStatus(text) {
        this.status && (this.status.textContent = text)
    }

    /**
     * @summary Measures at least ninety GPU-completed frames of the large scene, refusing to report when the tab
     * was hidden meanwhile.
     * @returns {Promise<void>}
     * @protected
     */
    async run() {
        let me = this, run = ++me.token;

        me.wasHidden = Boolean(document.hidden || document.visibilityState === 'hidden');

        if (me.wasHidden) {
            me.setStatus('Refused: the tab is hidden. Keep it visible and measure again.');
            return
        }

        me.setStatus('Building 200,000 nodes and 100,000 edges…');

        await me.nextFrame();

        if (run !== me.token) {
            return
        }

        let
            canvas   = me.canvas,
            renderer = me.renderer = Neo.create(GraphScene),
            context  = canvas.getContext('webgl2', {alpha: true, antialias: false, powerPreference: 'high-performance', premultipliedAlpha: true});

        if (!context) {
            me.setStatus('WebGL2 is not supported in this browser.');
            return
        }

        renderer.context = context;
        renderer.isPaused = true;
        renderer.initGl();
        renderer.updateSize({devicePixelRatio: window.devicePixelRatio || 1, height: canvas.clientHeight, width: canvas.clientWidth});
        renderer.setScene(me.constructor.buildScene());
        renderer.isPaused = false;

        let
            gl          = context,
            times       = [],
            warmLeft    = warmupFrames,
            measureLeft = measuredFrames;

        me.setStatus(`Warming up ${warmupFrames} frames…`);

        while (warmLeft > 0 || measureLeft > 0) {
            if (run !== me.token || document.hidden || document.visibilityState === 'hidden') {
                me.wasHidden = true;
                break
            }

            await me.nextFrame();

            if (run !== me.token) {
                return
            }

            renderer.camera.yaw += 0.01;

            let start = performance.now();

            renderer.render();

            let sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);

            gl.flush();
            await me.awaitFence(gl, sync);
            gl.deleteSync(sync);

            let elapsed = performance.now() - start;

            if (warmLeft > 0) {
                warmLeft--
            } else {
                times.push(elapsed);
                measureLeft--
            }

            if (measureLeft % 20 === 0 && measureLeft > 0) {
                me.setStatus(`Measuring… ${times.length} of ${measuredFrames} frames`)
            }
        }

        if (me.wasHidden || document.hidden || document.visibilityState === 'hidden') {
            me.setStatus('Refused: the tab was hidden while measuring. Keep it visible and measure again.');
            return
        }

        if (run !== me.token) {
            return
        }

        let
            {median, p95} = me.constructor.percentiles(times),
            gpu           = renderer.gpu || gl.getParameter(gl.RENDERER),
            line          = `GraphScene speed — GPU: ${gpu} — ${sceneSize.nodes} nodes, ${sceneSize.edges} edges — ${times.length} frames — median ${median.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`;

        me.result = line;
        me.setStatus(line);
        me.copyButton && (me.copyButton.disabled = false)
    }
}

export default Neo.setupClass(SpeedBench);
