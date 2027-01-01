/**
 * @file test/playwright/unit/examples/component/graphScene/SpeedBench.spec.mjs
 * @summary Pins the graphScene speed page's pure parts without a browser: the benchmark builds the same 200,000-node,
 * 100,000-edge scene every time, reports median and 95th percentiles, and the page loads through the same
 * `SpeedBench` class the browser construct uses.
 */

import {setup} from '../../../../setup.mjs';

setup({appConfig: {name: 'GraphSceneSpeedBenchTest'}});

import {readFileSync} from 'node:fs';
import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../src/Neo.mjs';
import * as core      from '../../../../../../src/core/_export.mjs';
import SpeedBench     from '../../../../../../examples/component/graphScene/SpeedBench.mjs';

test.describe('examples/component/graphScene/SpeedBench', () => {
    test('builds one deterministic scene of 200,000 nodes and 100,000 edges', () => {
        let first  = SpeedBench.buildScene(),
            second = SpeedBench.buildScene();

        expect(first.positions).toHaveLength(200000 * 3);
        expect(first.colors).toHaveLength(200000 * 3);
        expect(first.sizes).toHaveLength(200000);
        expect(first.edges).toHaveLength(100000 * 2);
        expect(first.positions).toBeInstanceOf(Float32Array);
        expect(first.edges).toBeInstanceOf(Uint32Array);
        expect(Array.from(first.positions.subarray(0, 6))).toEqual(Array.from(second.positions.subarray(0, 6)));
        expect(Array.from(first.edges.subarray(0, 6))).toEqual(Array.from(second.edges.subarray(0, 6)))
    });

    test('reports the median and 95th percentile of its frame times', () => {
        expect(SpeedBench.percentiles([5, 1, 3])).toEqual({median: 3, p95: 5});
        expect(SpeedBench.percentiles([4, 1, 3, 2])).toEqual({median: 2.5, p95: 4});

        let frames        = Array.from({length: 100}, (item, index) => index + 1),
            {median, p95} = SpeedBench.percentiles(frames);

        expect(median).toBe(50.5);
        expect(p95).toBe(95)
    });

    test('the speed page waits for GPU work, reports median and 95th percentile from at least 90 frames, and refuses a hidden tab', () => {
        let
            page   = readFileSync(new URL('../../../../../../examples/component/graphScene/speed.html', import.meta.url), 'utf8'),
            source = readFileSync(new URL('../../../../../../examples/component/graphScene/SpeedBench.mjs', import.meta.url), 'utf8');

        expect(page).toContain('./SpeedBench.mjs');
        expect(page).toContain('./speed.css');
        expect(page).toContain('id="canvas"');
        expect(source).toContain('fenceSync');
        expect(source).toContain('clientWaitSync');
        expect(source).toMatch(/measuredFrames\s*=\s*(\d+)/);
        expect(Number(source.match(/measuredFrames\s*=\s*(\d+)/)[1]), 'at least 90 measured frames').toBeGreaterThanOrEqual(90);
        expect(source).toContain('median ${median');
        expect(source).toContain('p95 ${p95');
        expect(source).toContain('tab was hidden');
        expect(source).toContain('Refused: the tab is hidden')
    })
});
