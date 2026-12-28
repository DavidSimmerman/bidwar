// Run: node --test src/lib/bid.test.ts   (Node 24 strips types natively)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readBid } from './bid.ts';
import { createGame, join, act, type Rules } from './engine.ts';

function mk(over: Partial<Rules> = {}) {
	const rules: Rules = {
		pool: 'T', players: 2, spots: null, rounds: 100, timerMs: null,
		budget: 20, mode: 'live', tie: 'toss', ...over
	};
	const s = createGame('g', rules, { id: 'p0', name: 'P0' }, ['A', 'B', 'C']);
	return join(s, { id: 'p1', name: 'P1' }, 0);
}

test('an empty box is not a bid of 0', () => {
	// a cleared type="number" input binds as null, an untouched one as ''
	for (const typed of ['', '  ', null, undefined]) {
		assert.deepEqual(readBid(typed, 0, 20), { error: 'Type an amount first' });
		assert.deepEqual(readBid(typed, 1, 20), { error: 'Type an amount first' });
	}
});

test('a typed 0 is a real sealed bid, but not a live one', () => {
	assert.deepEqual(readBid(0, 0, 20), { amount: 0 });
	assert.deepEqual(readBid('0', 0, 20), { amount: 0 });
	assert.deepEqual(readBid(0, 1, 20), { error: 'Bid at least $1' });
});

test('over budget is refused, never turned into all-in', () => {
	assert.deepEqual(readBid(50, 0, 20), { error: 'You only have $20' });
	assert.deepEqual(readBid(25, 6, 20), { error: 'You only have $20' });
	assert.deepEqual(readBid(20, 0, 20), { amount: 20 });
});

test('cents and junk are refused rather than rounded', () => {
	assert.deepEqual(readBid(5.5, 1, 20), { error: 'Whole dollars only' });
	assert.deepEqual(readBid('abc', 1, 20), { error: 'Whole dollars only' });
	assert.deepEqual(readBid(-3, 0, 20), { error: 'Bid at least $0' });
});

test('live: says yes exactly when the engine would take the raise', () => {
	for (let n = 0; n <= 25; n++) {
		const s = mk();
		act(s, 'p0', { type: 'raise', amount: 5 }, 0);
		act(s, 'p1', { type: 'raise', amount: n }, 0);
		const taken = s.round!.leaderId === 'p1' || s.lastResult?.winnerId === 'p1'; // all-in wins at once
		assert.equal('amount' in readBid(n, 5 + 1, 20), taken, `raise to ${n} over 5`);
	}
});

test('silent: whatever is accepted is sealed as typed', () => {
	for (let n = 0; n <= 25; n++) {
		const bid = readBid(n, 0, 20);
		const s = mk({ mode: 'silent' });
		act(s, 'p0', { type: 'seal', amount: n }, 0);
		assert.equal('amount' in bid, s.round!.sealed.p0 === n, `seal ${n}`);
	}
});
