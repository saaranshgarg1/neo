/**
 * @file test/playwright/unit/data/StoreHydrateRecordScan.spec.mjs
 * @summary `Store#hydrateRecord()` skips the O(N) visible `_items` scan for rows absent from `map`, while still
 * healing the `allItems` mirror and visible rows present in `map`.
 */
import {setup} from '../../setup.mjs';

setup({appConfig: {name: 'StoreHydrateRecordScanTest'}});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../src/Neo.mjs';
import * as core      from '../../../../src/core/_export.mjs';
import Model          from '../../../../src/data/Model.mjs';
import RecordFactory  from '../../../../src/data/RecordFactory.mjs';
import Store          from '../../../../src/data/Store.mjs';
import TreeStore      from '../../../../src/data/TreeStore.mjs';

/**
 * @summary Counts linear `Array#indexOf` scans on one collection's `_items` array.
 * @param {Neo.collection.Base} collection
 * @returns {Function} Reads the scan count.
 */
function countItemScans(collection) {
    let scans    = 0,
        items    = collection._items,
        original = items.indexOf;

    items.indexOf = function(...args) {
        scans++;
        return original.apply(this, args)
    };

    return () => scans
}

const model = () => ({module: Model, fields: [{name: 'id', type: 'String'}, {name: 'name', type: 'String'}]});

test.describe('Store#hydrateRecord hidden-row scan guard (#25720)', () => {
    let owned;

    test.beforeEach(() => owned = []);
    test.afterEach(() => owned.reverse().forEach(store => store.destroy()));

    const create = (module, config) => {
        const store = Neo.create(module, config);
        owned.push(store);
        return store
    };

    test('collapsed TreeStore descendant hydrates with 0 visible _items scans and joins the expanded projection', async () => {
        const tree = create(TreeStore, {
            autoInitRecords: false,
            model          : {module: Model, fields: [{name: 'id', type: 'String'}, {name: 'name', type: 'String'}]},
            data           : [
                {id: 'p',  name: 'Parent', isLeaf: false, collapsed: true},
                {id: 'c',  name: 'Child',  parentId: 'p'},
                {id: 'r2', name: 'Root 2'}
            ]
        });

        const visibleScans = countItemScans(tree),
              rawChild     = tree.getRawChildren('p')[0],
              record       = tree.get('c');

        expect(RecordFactory.isRecord(rawChild)).toBe(false);
        expect(RecordFactory.isRecord(record)).toBe(true);
        expect(tree.map.has('c')).toBe(false);
        expect(visibleScans(), 'no visible _items scan for a collapsed descendant').toBe(0);
        expect(tree.get('c')).toBe(record);

        await tree.expand('p');

        expect(tree.items.includes(record)).toBe(true);
        expect(tree.indexOf(record)).toBeGreaterThan(-1)
    });

    test('filtered-out flat Store row hydrates with 0 visible scans and a separately counted allItems mirror scan', () => {
        const store = create(Store, {
            autoInitRecords: false,
            model          : model(),
            data           : [
                {id: 'v', name: 'Visible'},
                {id: 'h', name: 'Hidden'}
            ]
        });

        store.filters = [{property: 'name', value: 'Visible'}];

        const rawHidden = store.allItems._items.find(item => item.id === 'h'),
              visibleScans = countItemScans(store),
              mirrorScans  = countItemScans(store.allItems),
              record       = store.hydrateRecord(rawHidden);

        expect(RecordFactory.isRecord(rawHidden)).toBe(false);
        expect(RecordFactory.isRecord(record)).toBe(true);
        expect(visibleScans(), 'no visible _items scan for a filtered-out row').toBe(0);
        expect(mirrorScans(), 'allItems mirror scan stays measured separately').toBe(1);
        expect(store.map.has('h')).toBe(false);
        expect(store.allItems.map.get('h')).toBe(record);
        expect(store.allItems._items.find(item => store.getKey(item) === 'h')).toBe(record);

        store.clearFilters();

        expect(store.get('h')).toBe(record);
        expect(store.indexOf(record)).toBe(1)
    });

    test('visible row hydrates in place with matching get(), indexOf() and allItems identity', () => {
        const store = create(Store, {
            autoInitRecords: false,
            model          : model(),
            data           : [
                {id: 'v', name: 'Visible'},
                {id: 'h', name: 'Hidden'}
            ]
        });

        store.filters = [{property: 'name', value: 'Visible'}];

        const visibleScans = countItemScans(store),
              mirrorScans  = countItemScans(store.allItems),
              record       = store.get('v');

        expect(RecordFactory.isRecord(record)).toBe(true);
        expect(visibleScans(), 'a visible row still resolves its slot').toBeGreaterThan(0);
        expect(mirrorScans(), 'allItems mirror scan stays measured separately').toBeGreaterThan(0);
        expect(store.get('v')).toBe(record);
        expect(store.indexOf(record)).toBe(0);
        expect(store.allItems.get('v')).toBe(record);
        expect(store._items[0]).toBe(record)
    })
});
