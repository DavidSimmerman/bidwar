// Run: node --test src/lib/board.test.ts
// Opens the real game page in a real browser and measures the draft board, because the way
// this breaks (a sheet taller than the screen) only shows up once something lays it out.
//
// No database: the db module is swapped for one in-memory game. The browser is not one of
// this repo's dependencies, so the test skips, saying so, on a machine that hasn't got one.
// PLAYWRIGHT points at another copy of Playwright.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join as path } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { createGame, join, type GameState } from './engine.ts';

const PLAYWRIGHT = process.env.PLAYWRIGHT ?? path(homedir(), 'kit/node_modules/playwright/index.mjs');
const skip = existsSync(PLAYWRIGHT) ? false : `no browser to measure with: ${PLAYWRIGHT} is missing`;

const store = globalThis as unknown as { boardGame: GameState };

/** A game one pick from the end, so nearly every row on the board is filled. */
function game(players: number, spots: number) {
	const items = Array.from({ length: players * spots + 1 }, (_, i) => `Pick number ${i + 1}`);
	const g = createGame('board', {
		pool: 'T', players, spots, rounds: 100, timerMs: null, budget: 50, mode: 'live', tie: 'toss'
	}, { id: 'p0', name: 'P0' }, items);
	for (let i = 1; i < players; i++) join(g, { id: `p${i}`, name: `P${i}` }, 0);
	for (const [i, p] of g.players.entries())
		for (let n = i ? 0 : 1; n < spots; n++) p.squad.push({ item: g.pool.shift()!, price: 1 });
	return g;
}

let server: ViteDevServer;
let browser: any;
let url: string;

/** The installed browser need not be the build this Playwright would download for itself. */
function browserPath() {
	const root = path(homedir(), '.cache/ms-playwright');
	return (existsSync(root) ? readdirSync(root) : [])
		.map((d) => path(root, d, 'chrome-headless-shell-linux64/chrome-headless-shell'))
		.find((p) => existsSync(p));
}

before(async () => {
	if (skip) return;
	server = await createServer({
		logLevel: 'error',
		cacheDir: 'node_modules/.vite-board-test', // leave a running dev server's cache alone
		server: { host: '127.0.0.1', port: 5199, strictPort: false, hmr: false, watch: null },
		plugins: [{
			name: 'one-game-in-memory',
			enforce: 'pre',
			load: (id) => id.endsWith('/src/lib/server/db.ts')
				? `export const initDb = async () => {};
				   export const withGame = async (id, fn) => (fn(globalThis.boardGame), globalThis.boardGame);`
				: undefined
		}]
	});
	await server.listen();
	url = server.resolvedUrls!.local[0];
	const { chromium } = await import(pathToFileURL(PLAYWRIGHT).href);
	browser = await chromium.launch({ executablePath: browserPath() });
});

after(async () => {
	await browser?.close();
	await server?.close();
});

async function openBoard(players: number, spots: number, width: number, height: number, reducedMotion = 'reduce') {
	store.boardGame = game(players, spots);
	const context = await browser.newContext({ viewport: { width, height }, reducedMotion });
	await context.addCookies([{ name: 'bw_pid', value: 'p0', url }]);
	const page = await context.newPage();
	await page.route(/fonts\.g/, (r: any) => r.abort());
	await page.goto(`${url}g/board`);
	await page.getByRole('button', { name: 'DRAFT BOARD' }).click();
	const title = page.getByText('DRAFT BOARD', { exact: true });
	await title.waitFor();
	return { page, title, close: () => context.close() };
}

for (const [players, spots] of [[4, 5], [4, 10], [2, 20]])
	for (const [width, height] of [[390, 664], [1440, 900]])
		test(`draft board fits: ${players} players x ${spots} spots at ${width}x${height}`, { skip }, async () => {
			const { page, title, close } = await openBoard(players, spots, width, height);
			const onScreen = async (what: string, el: typeof title) => {
				const b = await el.boundingBox();
				assert.ok(b && b.y >= 0 && b.y + b.height <= height, `${what} is off the screen: ${JSON.stringify(b)}`);
			};
			await onScreen('the title', title);

			// every pick can be brought into view, and the way out stays put meanwhile
			const last = page.locator('ol li').last();
			for (const row of [last, page.locator('ol li').first(), last]) {
				await row.scrollIntoViewIfNeeded();
				await onScreen('a pick', row);
				await onScreen('the title', title);
			}

			const button = page.getByRole('button', { name: 'CLOSE', exact: true }).filter({ hasText: /./ });
			await onScreen('the close button', button);
			await button.click();
			await title.waitFor({ state: 'detached' });

			// and there is dimmed page above the board to tap instead
			await page.getByRole('button', { name: 'DRAFT BOARD' }).click();
			await title.waitFor();
			await page.mouse.click(width / 2, 20);
			await title.waitFor({ state: 'detached' });
			await close();
		});

test('draft board slams in, and holds still under reduced motion', { skip }, async () => {
	for (const [motion, moves] of [['no-preference', true], ['reduce', false]] as const) {
		const { title, close } = await openBoard(4, 5, 390, 664, motion);
		const name = await title.evaluate((el: Element) => getComputedStyle(el.closest('.fixed')!).animationName);
		assert.equal(name !== 'none', moves, `${motion}: animation is ${name}`);
		await close();
	}
});
