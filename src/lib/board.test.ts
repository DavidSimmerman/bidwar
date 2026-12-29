// Run: node --test src/lib/board.test.ts
// Opens the real game page in a real browser and measures the draft board, because the way
// this breaks (a sheet taller than the screen) only shows up once something lays it out.
// Also checks what a finished game's link shows, that sharing a link always says how it went, and
// that both places you name yourself take Enter and refuse an empty name out loud.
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
import { act, createGame, join, type GameState } from './engine.ts';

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
				   export const listDrafts = async () => [];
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

async function openGame(g: GameState, pid: string, width = 390, height = 664, reducedMotion = 'reduce', setup = '') {
	store.boardGame = g;
	const context = await browser.newContext({ viewport: { width, height }, reducedMotion });
	await context.addCookies([{ name: 'bw_pid', value: pid, url }]);
	const page = await context.newPage();
	await page.route(/fonts\.g/, (r: any) => r.abort());
	if (setup) await page.addInitScript(setup);
	await page.goto(`${url}g/board`);
	return { page, context };
}

async function openBoard(players: number, spots: number, width: number, height: number, reducedMotion = 'reduce') {
	const { page, context } = await openGame(game(players, spots), 'p0', width, height, reducedMotion);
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

/** The same game with its last pick made. */
function finished(g = game(2, 5)) {
	act(g, 'p0', { type: 'raise', amount: 1 }, 0);
	assert.equal(g.status, 'over');
	return g;
}

test('a finished game shows its squads to anyone with the link', { skip }, async () => {
	for (const [pid, you, next] of [['stranger', 0, 'START YOUR OWN'], ['p0', 1, 'NEW GAME']] as const) {
		const { page, context } = await openGame(finished(), pid);
		await page.getByText('THE DRAFT IS DONE').waitFor({ timeout: 5000 });
		assert.equal(await page.locator('ol li').count(), 10, `${pid} sees every pick`);
		assert.equal(await page.getByText('(you)').count(), you, `${pid}: "(you)"`);
		assert.equal(await page.getByRole('link', { name: next }).getAttribute('href'), '/');
		assert.equal(await page.getByText('coming next').count(), 0, 'promises nothing that does not exist');
		await context.close();
	}
});

test('a stranger to a running game hears that it already started', { skip }, async () => {
	const { page, context } = await openGame(game(2, 5), 'stranger');
	await page.getByText('This game already started').waitFor({ timeout: 5000 });
	assert.equal(await page.getByRole('link', { name: 'START YOUR OWN' }).count(), 1);
	await context.close();
});

// What the browser offers: a share sheet that ends in `share`, a clipboard that ends in `copy`.
const browserThat = (share: 'works' | 'open' | 'closed' | 'broken' | 'missing', copy: 'works' | 'refused') => `
	window.shared = []; window.copied = [];
	const fail = (name) => Promise.reject(new DOMException('no', name));
	let open = false; // like a real one, a single share sheet at a time
	Object.defineProperty(navigator, 'share', { value: ${share === 'missing' ? 'undefined' : `async (d) => {
		if (open) return fail('InvalidStateError');
		shared.push(d.url);
		${share === 'closed' ? "return fail('AbortError');" : share === 'broken' ? "return fail('NotAllowedError');" : ''}
		${share === 'open' ? 'open = true; await new Promise((done) => (window.finishShare = done)); open = false;' : ''}
	}`} });
	Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => {
		${copy === 'refused' ? "await new Promise((r) => setTimeout(r, 50)); if (!window.allowed) return fail('NotAllowedError');" : ''}
		copied.push(t);
	} } });`;

for (const [share, copy, says] of [
	['works', 'works', null],
	['closed', 'works', null],
	['broken', 'works', 'LINK COPIED'],
	['missing', 'works', 'LINK COPIED'],
	['missing', 'refused', 'Couldn’t copy']
] as const)
	test(`SHARE SQUADS: share sheet ${share}, copying ${copy}`, { skip }, async () => {
		const { page, context } = await openGame(finished(), 'stranger', 390, 664, 'reduce', browserThat(share, copy));
		await page.getByRole('button', { name: 'SHARE SQUADS' }).click({ timeout: 5000 });
		if (says) await page.getByText(says).waitFor({ timeout: 5000 });
		else await page.waitForTimeout(200); // long enough for a wrong message to turn up
		const link = `${url}g/board`;
		const did = await page.evaluate('({ shared, copied })');
		assert.deepEqual(did.shared, share === 'missing' ? [] : [link]);
		assert.deepEqual(did.copied, says === 'LINK COPIED' ? [link] : []);
		assert.equal(await page.getByRole('alert').count(), copy === 'refused' ? 1 : 0);
		// refused, the link itself has to be there to take by hand
		assert.equal(await page.getByText(link).count(), copy === 'refused' ? 1 : 0);
		await context.close();
	});

for (const copy of ['works', 'refused'] as const)
	test(`SHARE SQUADS: a second tap while the share sheet is open does nothing, copying ${copy}`, { skip }, async () => {
		const { page, context } = await openGame(finished(), 'stranger', 390, 664, 'reduce', browserThat('open', copy));
		const button = page.getByRole('button', { name: 'SHARE SQUADS' });
		await button.dblclick({ timeout: 5000 });
		await page.waitForTimeout(200); // long enough for a wrong message to turn up
		assert.equal(await button.count(), 1, 'the button still says SHARE SQUADS');
		await page.evaluate('finishShare()');
		await page.waitForTimeout(200);
		assert.deepEqual(await page.evaluate('({ shared, copied })'), { shared: [`${url}g/board`], copied: [] });
		assert.equal(await page.getByRole('alert').count(), 0);
		await button.click(); // and once the sheet is closed it can be shared again
		assert.equal(await page.evaluate('shared.length'), 2);
		await context.close();
	});

for (const [players, pid] of [[2, 'p0'], [2, 'stranger'], [4, 'stranger']] as const)
	test(`the last SOLD popup leaves the final buttons clear: ${players} players, ${pid}`, { skip }, async () => {
		const g = game(players, 5);
		const { page, context } = await openGame(g, pid);
		await page.getByText(pid === 'p0' ? 'YOUR MOVE' : 'This game already started').waitFor({ timeout: 5000 });
		finished(g);
		const share = page.getByRole('button', { name: 'SHARE SQUADS' });
		await share.waitFor({ timeout: 5000 });
		await page.evaluate('scrollTo(0, document.documentElement.scrollHeight)');
		await page.waitForTimeout(700); // the popup has landed, and has well over a second left
		const popup = await page.getByText('SOLD', { exact: true }).locator('..').boundingBox();
		for (const el of [share, page.getByRole('link', { name: /NEW GAME|START YOUR OWN/ })]) {
			const b = await el.boundingBox();
			assert.ok(popup.y + popup.height <= b.y, `popup ${JSON.stringify(popup)} covers ${JSON.stringify(b)}`);
		}
		await context.close();
	});

const lobby = () => createGame('board', {
	pool: 'T', players: 3, spots: 5, rounds: 100, timerMs: null, budget: 50, mode: 'live', tie: 'toss'
}, { id: 'p0', name: 'P0' }, ['A']);

for (const [name, g] of [['SHARE SQUADS', () => finished(game(4, 5))], ['COPY INVITE LINK', lobby]] as const)
	test(`${name}: refused again, nothing on the page moves`, { skip }, async () => {
		const { page, context } = await openGame(g(), 'p0', 390, 664, 'reduce', browserThat('missing', 'refused'));
		const button = page.getByRole('button', { name });
		await button.click({ timeout: 5000 });
		await page.getByRole('alert').waitFor({ timeout: 5000 });
		await button.scrollIntoViewIfNeeded();
		await button.evaluate((el: Element) => {
			const tops = ((window as any).tops = new Set());
			const look = () => (tops.add(el.getBoundingClientRect().top), requestAnimationFrame(look));
			look();
		});
		await button.click();
		await page.waitForTimeout(300);
		assert.equal((await page.evaluate('[...tops]')).length, 1, 'the button stayed where it was');
		assert.equal(await page.getByRole('alert').count(), 1);

		await page.evaluate('window.allowed = true'); // a copy that works takes the message away
		await button.click();
		await page.getByText('COPIED').waitFor({ timeout: 5000 });
		assert.equal(await page.getByRole('alert').count(), 0);
		await context.close();
	});

test('COPY INVITE LINK says when copying is refused', { skip }, async () => {
	const { page, context } = await openGame(lobby(), 'p0', 390, 664, 'reduce', browserThat('missing', 'refused'));
	await page.getByRole('button', { name: 'COPY INVITE LINK' }).click();
	await page.getByRole('alert').filter({ hasText: 'Couldn’t copy' }).waitFor({ timeout: 5000 });
	assert.equal(await page.getByText(`${url}g/board`).count(), 1);
	await context.close();
});

/** Refused: says why, shakes the box (unless motion is off) and leaves you in it, every time.
 *  Nothing else moves, so the button is still under your thumb. */
async function refusesEmptyName(page: any, press: () => Promise<void>, shakes: boolean) {
	const box = page.getByLabel('Your name');
	const button = page.getByRole('button', { name: /JOIN THE WAR|LET'S GO/ });
	const top = () => button.evaluate((el: any) => { // offsets, so a press or an entrance doesn't count
		let y = 0;
		for (; el; el = el.offsetParent) y += el.offsetTop;
		return y;
	});
	const was = await top();
	await box.evaluate((el: any) => {
		(window as any).shakes = 0;
		const animate = el.animate;
		el.animate = function (...a: unknown[]) { (window as any).shakes++; return animate.apply(this, a); };
	});
	for (const [n, typed] of ['', '   '].entries()) {
		await box.fill(typed);
		await press();
		await page.getByRole('alert').filter({ hasText: 'Type your name first' }).waitFor({ timeout: 2000 });
		assert.equal(await box.evaluate((el: Element) => el === document.activeElement), true, 'the box has focus');
		assert.equal(await page.evaluate('shakes'), shakes ? n + 1 : 0, 'shakes once per refusal');
		assert.equal(await top(), was, 'the button stayed where it was');
	}
	assert.equal(await page.evaluate("localStorage.getItem('bw_name')"), null);
}

for (const motion of ['no-preference', 'reduce'] as const)
	for (const how of ['Enter', 'the button'] as const) {
		test(`joining with ${how}, motion ${motion}: an empty name is refused, a typed one joins`, { skip }, async () => {
			const g = lobby();
			const { page, context } = await openGame(g, 'p1', 390, 664, motion);
			page.setDefaultTimeout(5000);
			const press = () => how === 'Enter'
				? page.getByPlaceholder('your name').press('Enter')
				: page.getByRole('button', { name: 'JOIN THE WAR' }).click();
			await page.getByPlaceholder('your name').waitFor({ timeout: 5000 });
			await refusesEmptyName(page, press, motion !== 'reduce');
			await page.waitForTimeout(1200); // the page asks for news every second; that must not wipe the reason
			assert.equal(await page.getByRole('alert').count(), 1);
			assert.equal(g.players.length, 1, 'nobody has joined yet');

			await page.getByPlaceholder('your name').fill('Bob');
			await press();
			await page.getByText('Bob (you)').waitFor({ timeout: 5000 });
			assert.deepEqual(g.players.map((p) => p.name), ['P0', 'Bob']);
			assert.equal(page.url(), `${url}g/board`);
			await context.close();
		});

		test(`the welcome box with ${how}, motion ${motion}: an empty name is refused, a typed one is kept`, { skip }, async () => {
			const context = await browser.newContext({ viewport: { width: 390, height: 664 }, reducedMotion: motion });
			const page = await context.newPage();
			page.setDefaultTimeout(5000);
			await page.route(/fonts\.g/, (r: any) => r.abort());
			await page.goto(url);
			const box = page.getByPlaceholder('your name');
			const press = () => how === 'Enter' ? box.press('Enter') : page.getByRole('button', { name: 'LET\'S GO' }).click();
			await box.waitFor({ timeout: 5000 });
			await refusesEmptyName(page, press, motion !== 'reduce');

			await box.fill('Bob');
			await press();
			await box.waitFor({ state: 'hidden', timeout: 5000 });
			assert.equal(await page.evaluate("localStorage.getItem('bw_name')"), 'Bob');
			await context.close();
		});
	}
