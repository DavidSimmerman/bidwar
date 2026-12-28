// Run: node --test src/lib/engine.test.ts   (Node 24 strips types natively)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, join, act, resolveExpired, view, type Rules } from './engine.ts';

function mk(over: Partial<Rules> = {}, n = 2, items = ['A', 'B', 'C', 'D', 'E', 'F']) {
	const rules: Rules = {
		pool: 'T', players: n, spots: null, rounds: 100, timerMs: null,
		budget: 20, mode: 'live', tie: 'toss', ...over
	};
	let s = createGame('g', rules, { id: 'p0', name: 'P0' }, [...items]);
	for (let i = 1; i < n; i++) s = join(s, { id: `p${i}`, name: `P${i}` }, 0);
	return s;
}
const R = (s: ReturnType<typeof mk>) => s.round!;

test('lobby fills then auto-starts at target player count', () => {
	const s = mk({}, 3);
	assert.equal(s.status, 'active');
	assert.equal(s.players.length, 3);
	assert.ok(s.round);
});

test('live 2p: opener bids, other passes → opener wins and pays', () => {
	const s = mk();
	act(s, 'p0', { type: 'raise', amount: 5 }, 0);
	act(s, 'p1', { type: 'pass' }, 0);
	assert.equal(s.lastResult?.winnerId, 'p0');
	assert.equal(s.lastResult?.price, 5);
	assert.equal(s.players[0].budget, 15);
	assert.deepEqual(s.players[0].squad, [{ item: 'A', price: 5 }]);
});

test('live: the opener cannot pass to open (must bid ≥ $1)', () => {
	const s = mk();
	act(s, 'p0', { type: 'pass' }, 0);
	assert.equal(R(s).currentBid, 0);
	assert.equal(R(s).turnId, 'p0');
	assert.equal(s.status, 'active');
});

test('live 3p: re-raising resolves to the last bidder standing', () => {
	const s = mk({}, 3);
	act(s, 'p0', { type: 'raise', amount: 2 }, 0);
	act(s, 'p1', { type: 'raise', amount: 4 }, 0);
	act(s, 'p2', { type: 'raise', amount: 6 }, 0);
	act(s, 'p0', { type: 'pass' }, 0);
	act(s, 'p1', { type: 'pass' }, 0);
	assert.equal(s.lastResult?.winnerId, 'p2');
	assert.equal(s.lastResult?.price, 6);
	assert.equal(s.players[2].budget, 14);
});

test('live: cannot bid below the standing bid or over budget', () => {
	const s = mk();
	act(s, 'p0', { type: 'raise', amount: 5 }, 0);
	act(s, 'p1', { type: 'raise', amount: 5 }, 0); // not higher → ignored
	assert.equal(R(s).currentBid, 5);
	act(s, 'p1', { type: 'raise', amount: 999 }, 0); // over budget → ignored
	assert.equal(R(s).currentBid, 5);
});

test('silent 3p: highest sealed bid wins, pays own bid', () => {
	const s = mk({ mode: 'silent' }, 3);
	act(s, 'p0', { type: 'seal', amount: 5 }, 0);
	act(s, 'p1', { type: 'seal', amount: 8 }, 0);
	act(s, 'p2', { type: 'seal', amount: 3 }, 0);
	assert.equal(s.lastResult?.winnerId, 'p1');
	assert.equal(s.lastResult?.price, 8);
});

test('silent tie → toss moves to next item', () => {
	const s = mk({ mode: 'silent', tie: 'toss' });
	act(s, 'p0', { type: 'seal', amount: 6 }, 0);
	act(s, 'p1', { type: 'seal', amount: 6 }, 0);
	assert.equal(s.lastResult?.winnerId, null);
	assert.equal(R(s).item, 'B');
});

test('silent tie → rebid keeps item, restricts to the tied players', () => {
	const s = mk({ mode: 'silent', tie: 'rebid' });
	act(s, 'p0', { type: 'seal', amount: 6 }, 0);
	act(s, 'p1', { type: 'seal', amount: 6 }, 0);
	assert.equal(R(s).item, 'A');
	assert.equal(R(s).tieCount, 1);
	assert.deepEqual(R(s).only, ['p0', 'p1']);
	assert.deepEqual(R(s).sealed, {});
});

test('silent tie → live converts the round and raises the floor', () => {
	const s = mk({ mode: 'silent', tie: 'live' });
	act(s, 'p0', { type: 'seal', amount: 6 }, 0);
	act(s, 'p1', { type: 'seal', amount: 6 }, 0);
	assert.equal(R(s).mode, 'live');
	assert.equal(R(s).currentBid, 6);
	assert.equal(R(s).turnId, 'p0');
});

// Ann and Bob tie and Cat bids less. Whoever ends up with the item, it must be Ann or Bob, for the tied price.
function tied(over: Partial<Rules>, amount: number, n = 3) {
	const s = mk({ mode: 'silent', ...over }, n);
	act(s, 'p0', { type: 'seal', amount }, 0);
	act(s, 'p1', { type: 'seal', amount }, 0);
	for (let i = 2; i < n; i++) act(s, `p${i}`, { type: 'seal', amount: 2 }, 0);
	return s;
}
function soldAtTie(s: ReturnType<typeof mk>, winners: string[], price: number) {
	const id = s.lastResult?.winnerId ?? '';
	assert.ok(winners.includes(id), `${id || 'nobody'} won, expected one of ${winners}`);
	assert.equal(s.lastResult?.item, 'A');
	assert.equal(s.lastResult?.price, price);
	const w = s.players.find((p) => p.id === id)!;
	assert.equal(w.budget, s.rules.budget - price);
	assert.deepEqual(w.squad, [{ item: 'A', price }]);
	assert.equal(s.roundsPlayed, 1);
	assert.equal(R(s).item, 'B');
}

test('all-in tie → live: nobody can go higher, so it is a coin flip at the tied price', (t) => {
	for (const n of [2, 3, 4])
		for (const [roll, winner] of [[0, 'p0'], [0.99, 'p1']] as const) {
			t.mock.method(Math, 'random', () => roll);
			soldAtTie(tied({ tie: 'live' }, 20, n), [winner], 20); // no dead turn first
		}
});

test('tie → live: everyone passes → the last tied player in gets it at the tied price', () => {
	const s = tied({ tie: 'live' }, 6);
	act(s, 'p0', { type: 'pass' }, 0);
	act(s, 'p1', { type: 'pass' }, 0);
	soldAtTie(s, ['p1'], 6);
});

test('tie → live: the clock runs out on everyone → still a tied player at the tied price', () => {
	const s = tied({ tie: 'live', timerMs: 10_000 }, 6);
	resolveExpired(s, 20_000);
	resolveExpired(s, 25_000);
	soldAtTie(s, ['p1'], 6);
});

test('tie → live: the turn goes to someone who can raise; passing leaves it to the rest', (t) => {
	const start = () => {
		const s = mk({ mode: 'silent', tie: 'live' }, 3);
		s.players[2].budget = 30; // only p2 has more than the others' all-in
		for (const id of ['p0', 'p1', 'p2']) act(s, id, { type: 'seal', amount: 20 }, 0);
		assert.equal(R(s).turnId, 'p2');
		return s;
	};
	const raised = start();
	act(raised, 'p2', { type: 'raise', amount: 21 }, 0);
	assert.equal(raised.lastResult?.winnerId, 'p2');
	assert.equal(raised.lastResult?.price, 21);

	for (const [roll, winner] of [[0, 'p0'], [0.99, 'p1']] as const) {
		t.mock.method(Math, 'random', () => roll);
		const passed = start();
		act(passed, 'p2', { type: 'pass' }, 0);
		soldAtTie(passed, [winner], 20);
	}
});

test('tie → live: raising over the tie still works as a normal auction', () => {
	const s = tied({ tie: 'live' }, 6);
	act(s, 'p0', { type: 'raise', amount: 7 }, 0);
	assert.equal(R(s).turnId, 'p1');
	act(s, 'p1', { type: 'pass' }, 0);
	soldAtTie(s, ['p0'], 7);
});

test('tie → rebid: the clock runs out with no new bids → a tied player at the tied price', (t) => {
	for (const [roll, winner] of [[0, 'p0'], [0.99, 'p1']] as const) {
		t.mock.method(Math, 'random', () => roll);
		const s = tied({ tie: 'rebid', timerMs: 10_000 }, 7);
		assert.equal(R(s).tieCount, 1);
		resolveExpired(s, 20_000);
		soldAtTie(s, [winner], 7);
	}
});

test('tie → rebid: sealing $0 is a pass, so the other tied player gets it', () => {
	const s = tied({ tie: 'rebid', timerMs: 10_000 }, 7);
	act(s, 'p0', { type: 'seal', amount: 0 }, 0);
	resolveExpired(s, 20_000);
	soldAtTie(s, ['p1'], 7);

	const both = tied({ tie: 'rebid' }, 7);
	act(both, 'p0', { type: 'seal', amount: 0 }, 0);
	act(both, 'p1', { type: 'seal', amount: 0 }, 0);
	soldAtTie(both, ['p0', 'p1'], 7);
});

test('tie → rebid: a lower new bid is a pass, never a cheaper win', (t) => {
	const low = tied({ tie: 'rebid', timerMs: 10_000 }, 7);
	act(low, 'p0', { type: 'seal', amount: 1 }, 0);
	resolveExpired(low, 20_000);
	soldAtTie(low, ['p1'], 7);

	const lowAndZero = tied({ tie: 'rebid' }, 7);
	act(lowAndZero, 'p0', { type: 'seal', amount: 1 }, 0);
	act(lowAndZero, 'p1', { type: 'seal', amount: 0 }, 0);
	soldAtTie(lowAndZero, ['p0', 'p1'], 7);

	for (const [roll, winner] of [[0, 'p0'], [0.99, 'p1']] as const) {
		t.mock.method(Math, 'random', () => roll);
		const bothLow = tied({ tie: 'rebid' }, 7);
		act(bothLow, 'p0', { type: 'seal', amount: 3 }, 0);
		act(bothLow, 'p1', { type: 'seal', amount: 3 }, 0); // must not re-tie at $3
		soldAtTie(bothLow, [winner], 7);
	}
});

test('tie → rebid: holding the tied price beats dropping below it, and going higher beats holding', () => {
	const held = tied({ tie: 'rebid' }, 7);
	act(held, 'p0', { type: 'seal', amount: 7 }, 0);
	act(held, 'p1', { type: 'seal', amount: 6 }, 0);
	soldAtTie(held, ['p0'], 7);

	const higher = tied({ tie: 'rebid' }, 7);
	act(higher, 'p0', { type: 'seal', amount: 7 }, 0);
	act(higher, 'p1', { type: 'seal', amount: 9 }, 0);
	soldAtTie(higher, ['p1'], 9);

	const again = tied({ tie: 'rebid' }, 7);
	act(again, 'p0', { type: 'seal', amount: 9 }, 0);
	act(again, 'p1', { type: 'seal', amount: 9 }, 0); // the tie moves up to $9 and holds there
	act(again, 'p0', { type: 'seal', amount: 8 }, 0);
	act(again, 'p1', { type: 'seal', amount: 8 }, 0);
	soldAtTie(again, ['p0', 'p1'], 9);
});

test('however a tie is broken, a tied player pays at least the tied amount', () => {
	let seed = 1; // fixed seed, so a failure repeats
	const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
	let ties = 0;
	for (let g = 0; g < 4000; g++) {
		const n = 2 + rnd(3);
		const s = mk({ mode: 'silent', tie: (['rebid', 'live', 'random'] as const)[rnd(3)], timerMs: 1000 }, n);
		for (const p of s.players) p.budget = 5 + rnd(4);
		const budgets = s.players.map((p) => p.budget);
		const first = budgets.map((b) => rnd(b + 1));
		const top = Math.max(...first);
		const tiedIds = s.players.filter((_, i) => first[i] === top).map((p) => p.id);
		first.forEach((amount, i) => act(s, `p${i}`, { type: 'seal', amount }, 0));
		if (top === 0 || tiedIds.length < 2) continue;
		ties++;
		for (let now = 0, moves = 0; s.roundsPlayed === 0; moves++) {
			assert.ok(moves < 500, 'tie-break never ended');
			const id = `p${rnd(n)}`;
			const roll = rnd(4);
			if (roll === 0) resolveExpired(s, (now += 1001));
			else if (roll === 1) act(s, id, { type: 'pass' }, now);
			else act(s, id, { type: R(s).mode === 'live' ? 'raise' : 'seal', amount: rnd(10) }, now);
		}
		const { winnerId, price } = s.lastResult!;
		const what = `game ${g} (${s.rules.tie}), tie at $${top}: ${s.log.join(' / ')}`;
		assert.ok(tiedIds.includes(winnerId ?? ''), what);
		assert.ok(price >= top, what);
		assert.equal(s.players.find((p) => p.id === winnerId)!.budget, budgets[Number(winnerId!.slice(1))] - price, what);
	}
	assert.ok(ties > 500, `only ${ties} ties were played`);
});

test('tie → random picks one of the tied players at the tie price', () => {
	const s = mk({ mode: 'silent', tie: 'random' });
	act(s, 'p0', { type: 'seal', amount: 6 }, 0);
	act(s, 'p1', { type: 'seal', amount: 6 }, 0);
	assert.ok(['p0', 'p1'].includes(s.lastResult?.winnerId ?? ''));
	assert.equal(s.lastResult?.price, 6);
});

test('solo: when one bidder is left they can Take for $1', () => {
	const s = mk({ budget: 5 });
	act(s, 'p0', { type: 'raise', amount: 1 }, 0);
	act(s, 'p1', { type: 'raise', amount: 5 }, 0); // p1 all-in → wins A immediately, now broke
	assert.equal(s.players[1].budget, 0);
	assert.equal(R(s).solo, true); // round B: only p0 can bid
	act(s, 'p0', { type: 'take' }, 0);
	assert.equal(s.lastResult?.item, 'B');
	assert.equal(s.lastResult?.price, 1);
	assert.deepEqual(s.players[0].squad.find((x) => x.item === 'B'), { item: 'B', price: 1 });
});

test('solo: Pass hands the item to a player who still needs spots', () => {
	const s = mk({ budget: 5 });
	act(s, 'p0', { type: 'raise', amount: 1 }, 0);
	act(s, 'p1', { type: 'raise', amount: 5 }, 0);
	act(s, 'p0', { type: 'pass' }, 0); // p1 broke
	act(s, 'p0', { type: 'pass' }, 0); // solo p0 passes B → dealt to p1 free
	assert.deepEqual(s.players[1].squad.find((x) => x.item === 'B'), { item: 'B', price: 0 }); // dealt free
	assert.equal(s.lastResult?.winnerId, 'p1');
	assert.equal(s.lastResult?.price, 0);
});

test('an all-in bid nobody can top wins immediately (no dead pass-back)', () => {
	const s = mk(); // budget 20
	act(s, 'p0', { type: 'raise', amount: 20 }, 0); // all-in; p1 cannot exceed 20
	assert.equal(s.lastResult?.winnerId, 'p0');
	assert.equal(s.lastResult?.price, 20); // p1 never got a dead turn
});

test('opener timeout auto-opens at $1 — a fresh item never goes unsold', () => {
	const s = mk({ timerMs: 10_000 });
	resolveExpired(s, 20_000); // p0 (opener) times out before bidding
	assert.equal(R(s).currentBid, 1);
	assert.equal(R(s).leaderId, 'p0');
	assert.equal(R(s).turnId, 'p1');
	assert.equal(s.status, 'active');
});

test('silent round with no bids is dealt to a needer, not tossed', () => {
	const s = mk({ mode: 'silent' });
	act(s, 'p0', { type: 'seal', amount: 0 }, 0);
	act(s, 'p1', { type: 'seal', amount: 0 }, 0);
	assert.notEqual(s.lastResult?.winnerId, null); // someone gets it free — never "no sale"
	assert.equal(s.lastResult?.price, 0);
});

test('dealing: everyone broke with open spots → items handed out round-robin, game ends', () => {
	const s = mk({ budget: 1, spots: 3 }, 2, ['A', 'B', 'C', 'D', 'E', 'F']);
	act(s, 'p0', { type: 'raise', amount: 1 }, 0); // p0 all-in wins A (p1 can't top $1)
	assert.equal(R(s).solo, true); // round B: only p1 still has money
	act(s, 'p1', { type: 'take' }, 0); // p1 takes B → both broke, 2 open spots each → auto-deal
	assert.equal(s.status, 'over');
	assert.equal(s.players[0].squad.length, 3);
	assert.equal(s.players[1].squad.length, 3);
	assert.equal(s.players[0].squad[0].item, 'A');
});

test('rounds cap ends the game even with pool/spots left', () => {
	const s = mk({ rounds: 1 });
	act(s, 'p0', { type: 'raise', amount: 1 }, 0);
	act(s, 'p1', { type: 'pass' }, 0);
	assert.equal(s.status, 'over');
});

test('live timeout auto-passes the player on the clock', () => {
	const s = mk({ timerMs: 10_000 });
	act(s, 'p0', { type: 'raise', amount: 4 }, 0); // p0 leads, p1 to act
	resolveExpired(s, 20_000); // p1 times out → p0 wins
	assert.equal(s.lastResult?.winnerId, 'p0');
	assert.equal(s.lastResult?.price, 4);
});

test('actions from a non-player are ignored (no crash)', () => {
	const s = mk({ mode: 'silent' });
	act(s, 'ghost', { type: 'seal', amount: 99 }, 0);
	assert.equal(R(s).item, 'A');
});

test('view exposes every squad (draft board) and never leaks sealed amounts', () => {
	const s = mk({ mode: 'silent' }, 3);
	act(s, 'p0', { type: 'seal', amount: 7 }, 0);
	const v = view(s, 'p1', 0);
	assert.equal(v.players.length, 3);
	assert.equal(v.round?.sealedCount, 1);
	assert.equal(JSON.stringify(v).includes('"sealed"'), false);
});

// A player id is the bw_pid cookie, the only credential there is. Printing one hands over the player.
test('view never contains a player id, whoever asks and whatever the state', () => {
	const live = mk({}, 3);
	act(live, 'p0', { type: 'raise', amount: 2 }, 0);
	assert.equal(R(live).leaderId, 'p0');

	const silent = mk({ mode: 'silent' }, 3);
	act(silent, 'p0', { type: 'seal', amount: 7 }, 0);

	const solo = mk({ budget: 5 });
	act(solo, 'p0', { type: 'raise', amount: 1 }, 0);
	act(solo, 'p1', { type: 'raise', amount: 5 }, 0);
	assert.equal(R(solo).solo, true);
	assert.equal(solo.lastResult?.winnerId, 'p1');

	const over = mk({ rounds: 1 });
	act(over, 'p0', { type: 'raise', amount: 20 }, 0);
	assert.equal(over.status, 'over');

	const lobby = mk();
	lobby.status = 'lobby';
	lobby.round = null;

	for (const [state, s] of Object.entries({ lobby, live, silent, solo, over })) {
		for (const caller of ['p0', 'p1', 'ghost']) {
			const out = JSON.stringify(view(s, caller, 0));
			for (const pid of [...s.players.map((p) => p.id), 'ghost'])
				assert.equal(out.includes(pid), false, `${state}: ${caller} was sent ${pid}`);
		}
	}
});

test('view seat ids still say who you are, who leads, whose turn it is and who won', () => {
	const s = mk({}, 3);
	act(s, 'p0', { type: 'raise', amount: 20 }, 0); // all-in: p0 wins A, p1 opens B
	act(s, 'p1', { type: 'raise', amount: 3 }, 0);
	const v = view(s, 'p2', 0);
	const name = (id: string | null | undefined) => v.players.find((p) => p.id === id)?.name;
	assert.equal(new Set(v.players.map((p) => p.id)).size, 3);
	assert.equal(name(v.youId), 'P2');
	assert.equal(name(v.round?.leaderId), 'P1');
	assert.equal(name(v.round?.turnId), 'P2');
	assert.equal(name(v.lastResult?.winnerId), 'P0');
	assert.equal(v.round?.yourTurn, true);

	const stranger = view(s, 'ghost', 0);
	assert.equal(stranger.youId, null);
	assert.equal(stranger.joined, false);
});

test('fixed draft, last player with an open spot cannot throw the item away', () => {
	// p1 fills up (spots = 2); p0 is then the only player who still needs anyone.
	const s = mk({ spots: 2 }, 2);
	for (let i = 0; i < 2 && s.round; i++) {
		const t = R(s).turnId!;
		if (t === 'p1') {
			act(s, 'p1', { type: 'raise', amount: 1 }, 0);
			act(s, 'p0', { type: 'pass' }, 0);
		} else {
			act(s, 'p0', { type: 'raise', amount: 1 }, 0);
			act(s, 'p1', { type: 'raise', amount: 2 }, 0);
			act(s, 'p0', { type: 'pass' }, 0);
		}
	}
	assert.equal(s.players[1].squad.length, 2); // p1 full
	assert.equal(R(s).solo, true);
	assert.equal(view(s, 'p0', 0).round?.mustTake, true);

	const item = R(s).item;
	act(s, 'p0', { type: 'pass' }, 0); // refused — tossing it would strand p0 short
	assert.equal(R(s).item, item, 'round should not move on');
	assert.equal(s.players[0].squad.length, 0);

	act(s, 'p0', { type: 'take' }, 0); // taking still works
	assert.deepEqual(s.players[0].squad.at(-1), { item, price: 1 });
});

test('fixed draft, sole needer on the clock auto-takes instead of stalling', () => {
	const s = mk({ spots: 2, timerMs: 1000 }, 2);
	for (let i = 0; i < 2 && s.round; i++) {
		const t = R(s).turnId!;
		if (t === 'p1') {
			act(s, 'p1', { type: 'raise', amount: 1 }, 0);
			act(s, 'p0', { type: 'pass' }, 0);
		} else {
			act(s, 'p0', { type: 'raise', amount: 1 }, 0);
			act(s, 'p1', { type: 'raise', amount: 2 }, 0);
			act(s, 'p0', { type: 'pass' }, 0);
		}
	}
	assert.equal(R(s).solo, true);
	const item = R(s).item;
	resolveExpired(s, 999_999); // clock runs out
	assert.deepEqual(s.players[0].squad.at(-1), { item, price: 1 });
});
