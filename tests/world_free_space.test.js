import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { getNearestFreeSpace } from '../src/agent/library/world.js';

function flatWorldBot({ occupied = new Set(), overhead = new Set(), support = 'bedrock' } = {}) {
    const candidates = [new Vec3(0, 64, 0), new Vec3(4, 64, 4)];
    return {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        findBlocks: () => candidates,
        blockAt(position) {
            const p = position.floored();
            const key = `${p.x},${p.y},${p.z}`;
            if (occupied.has(key) || overhead.has(key)) return { name: 'stone', boundingBox: 'block', position: p };
            if (p.y === 63) return { name: support, boundingBox: 'block', position: p, diggable: false, drops: [] };
            return { name: 'air', boundingBox: 'empty', position: p };
        },
    };
}

test('a 2x2 free space is rejected when one cell is occupied', () => {
    const bot = flatWorldBot({ occupied: new Set(['1,64,0']) });
    assert.deepEqual(getNearestFreeSpace(bot, 2, 8), new Vec3(4, 64, 4));
});

test('a single free cell can still be found', () => {
    const bot = flatWorldBot({ occupied: new Set(['1,64,0']) });
    assert.deepEqual(getNearestFreeSpace(bot, 1, 8), new Vec3(0, 64, 0));
});

test('solid non-diggable support such as bedrock is accepted', () => {
    const bot = flatWorldBot();
    assert.deepEqual(getNearestFreeSpace(bot, 1, 8), new Vec3(0, 64, 0));
});

test('no valid support returns null', () => {
    const bot = {
        findBlocks: () => [new Vec3(0, 64, 0)],
        blockAt: position => ({ name: 'air', boundingBox: 'empty', position }),
    };
    assert.equal(getNearestFreeSpace(bot, 1, 8), null);
});

test('a space with a blocked head cell is rejected in favour of another candidate', () => {
    const bot = flatWorldBot({ overhead: new Set(['0,65,0']) });
    assert.deepEqual(getNearestFreeSpace(bot, 1, 8), new Vec3(4, 64, 4));
});

test('invalid size and distance values return null', () => {
    const bot = flatWorldBot();
    assert.equal(getNearestFreeSpace(bot, 0, 8), null);
    assert.equal(getNearestFreeSpace(bot, 1.5, 8), null);
    assert.equal(getNearestFreeSpace(bot, 1, NaN), null);
});
