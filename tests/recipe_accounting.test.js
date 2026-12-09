import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ingredientsFromPrismarineRecipe,
    calculateLimitingResource,
} from '../src/utils/recipe_accounting.js';

const names = new Map([[1, 'oak_planks'], [2, 'stick'], [3, 'iron_ingot']]);
const getItemName = id => names.get(id);

test('shaped recipes sum repeated occupied slots and ignore empty slots', () => {
    const recipe = {
        inShape: [
            [{ id: 1, count: 1 }, { id: 1, count: 1 }, { id: -1, count: 0 }],
            [{ id: 2, count: 1 }, null, { id: 1, count: 1 }],
        ],
    };
    assert.deepEqual(ingredientsFromPrismarineRecipe(recipe, getItemName), {
        oak_planks: 3,
        stick: 1,
    });
});

test('unshaped recipe negative counts are treated as positive quantities', () => {
    const recipe = {
        ingredients: [
            { id: 1, count: -3 },
            { id: 2, count: -2 },
            { id: 1, count: -1 },
        ],
    };
    assert.deepEqual(ingredientsFromPrismarineRecipe(recipe, getItemName), {
        oak_planks: 4,
        stick: 2,
    });
});

test('invalid ingredients, unknown item ids and non-finite counts are ignored', () => {
    const recipe = {
        inShape: [[null, { id: -1, count: 1 }, { id: 99, count: 1 },
            { id: 1, count: NaN }, { id: 2, count: 0 }, { id: 3, count: 2 }]],
    };
    assert.deepEqual(ingredientsFromPrismarineRecipe(recipe, getItemName), { iron_ingot: 2 });
});

test('limiting resource uses positive requirements and identifies the smallest ratio', () => {
    assert.deepEqual(
        calculateLimitingResource(
            { oak_planks: 7, stick: 4 },
            { oak_planks: 3, stick: 2 },
        ),
        { num: 2, limitingResource: 'stick' },
    );
});

test('missing inventory is zero and fractional limits are supported when requested', () => {
    assert.deepEqual(
        calculateLimitingResource({ oak_planks: 3 }, { oak_planks: 2, stick: 1 }),
        { num: 0, limitingResource: 'stick' },
    );
    assert.deepEqual(
        calculateLimitingResource({ oak_planks: 3.5 }, { oak_planks: 2 }, false),
        { num: 1.75, limitingResource: 'oak_planks' },
    );
});

test('empty or invalid requirements return zero instead of Infinity', () => {
    assert.deepEqual(calculateLimitingResource({ oak_planks: 99 }, {}), {
        num: 0,
        limitingResource: null,
    });
    assert.deepEqual(calculateLimitingResource({ oak_planks: 99 }, { oak_planks: -1 }), {
        num: 0,
        limitingResource: null,
    });
});
