<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { fly, scale } from 'svelte/transition';
	import { elasticOut } from 'svelte/easing';
	import { page } from '$app/state';
	import SplitBackground from '$lib/SplitBackground.svelte';
	import type { GameView } from '$lib/engine';
	import { readBid } from '$lib/bid';

	const id = page.params.id;
	let v = $state<GameView | null>(null);
	let notFound = $state(false);
	let joinName = $state('');
	let custom = $state<string | number | null>('');
	let bidBox = $state<HTMLDivElement>();
	let err = $state('');
	let rejects = $state(0); // bumped per complaint so a repeat of the same one replays its shake
	let sending = $state(false);
	let lastTurn = '';
	let copied = $state(false);
	let showBoard = $state(false);
	let introDone = $state(false);
	let popup = $state<{ name: string; item: string; price: number; color: string } | null>(null);
	let lastRounds = -1;
	let introStarted = false;
	let popTimer: ReturnType<typeof setTimeout>;

	let deadlineAt = $state<number | null>(null);
	let nowMs = $state(Date.now());
	const msLeft = $derived(deadlineAt == null ? null : Math.max(0, deadlineAt - nowMs));

	// convenience derives
	const me = $derived(v?.players.find((p) => p.id === v!.youId) ?? null);
	const colors = $derived((v?.players ?? []).map((p) => p.color));

	function apply(view: GameView) {
		// pop a toast whenever a new round resolves with a winner
		const lr = view.lastResult;
		if (lastRounds >= 0 && view.roundsPlayed > lastRounds && lr?.winnerId) {
			const w = view.players.find((p) => p.id === lr.winnerId);
			popup = { name: lr.winnerName ?? 'Someone', item: lr.item, price: lr.price, color: w?.color ?? '#5b8cff' };
			clearTimeout(popTimer);
			popTimer = setTimeout(() => (popup = null), 2600);
		}
		lastRounds = view.roundsPlayed;
		// a typed amount and its complaint belong to one turn; never carry them into the next
		const r = view.round;
		const turn = [view.joined, view.status, view.roundsPlayed, r?.mode, r?.turnId, r?.currentBid, r?.youSealed].join();
		if (turn !== lastTurn) {
			custom = '';
			err = '';
		}
		lastTurn = turn;
		v = view;
		deadlineAt = view.round?.msLeft != null ? Date.now() + view.round.msLeft : null;
	}

	// reveal the game UI only once the split intro has played (skip the wait for reduced-motion)
	$effect(() => {
		if (v?.status === 'active' && !introStarted) {
			introStarted = true;
			const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
			if (reduce) introDone = true;
			else setTimeout(() => (introDone = true), 1450);
		}
	});
	async function refresh() {
		try {
			const res = await fetch(`/api/game/${id}`);
			if (res.status === 404) return (notFound = true);
			if (res.ok) apply(await res.json());
		} catch {
			/* transient — next tick retries */
		}
	}
	function complain(msg: string) {
		err = msg;
		rejects++;
	}
	// one move at a time: a double tap must not land a second bid on the next item
	async function send(body: Record<string, unknown>) {
		if (sending) return;
		sending = true;
		err = '';
		const turn = lastTurn;
		try {
			const res = await fetch(`/api/game/${id}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(8000) // a dead phone connection can hang rather than fail
			});
			if (!res.ok) throw new Error(`${res.status}`);
			apply(await res.json());
			custom = '';
		} catch {
			// if a poll has already moved the game on, only the reply was lost, or it's too late to retry
			if (lastTurn === turn) complain('That didn’t go through. Try again.');
		} finally {
			sending = false;
		}
	}

	const join = () => {
		// Joining from an invite link is the other place you name yourself, so remember it
		// here too — otherwise the home page keeps asking. Same 16-char cap as NameGate.
		const n = joinName.trim().slice(0, 16);
		if (n) localStorage.setItem('bw_name', n);
		return send({ op: 'join', name: n || 'Player' });
	};
	const startNow = () => send({ op: 'start' });
	const raise = (amount: number) => send({ op: 'raise', amount });
	const pass = () => send({ op: 'pass' });
	const take = () => send({ op: 'take' });
	const seal = (amount: number) => send({ op: 'seal', amount });

	const motionOK = () =>
		typeof matchMedia === 'undefined' || !matchMedia('(prefers-reduced-motion: reduce)').matches;

	// Shake the box itself rather than re-keying it: a {#key} would remount the input and drop
	// the keyboard. Same moves as `.shake` in app.css.
	function rejectBid(msg: string) {
		complain(msg);
		bidBox?.querySelector('input')?.focus();
		if (motionOK())
			bidBox?.animate(
				[0, -6, 5, -3, 2, 0].map((x) => ({ transform: `translateX(${x}px)` })),
				{ duration: 320, easing: 'ease-in-out' }
			);
	}
	function bidCustom() {
		const bid = readBid(custom, (v?.round?.currentBid ?? 0) + 1, me?.budget ?? 0);
		if ('error' in bid) rejectBid(bid.error);
		else raise(bid.amount);
	}
	function sealCustom() {
		const bid = readBid(custom, 0, me?.budget ?? 0);
		if ('error' in bid) rejectBid(bid.error);
		else seal(bid.amount);
	}
	async function copyLink() {
		try {
			await navigator.clipboard.writeText(location.href);
			err = ''; // not before: an old complaint blinking out and back makes the page jump
			copied = true;
			setTimeout(() => (copied = false), 1500);
		} catch {
			// refused, or no clipboard at all; the link is on the page to take by hand
			complain('Couldn’t copy. Select the link below instead.');
		}
	}
	async function shareSquads() {
		if (!navigator.share) return copyLink();
		try {
			await navigator.share({ title: 'Bid War: final squads', url: location.href });
			err = '';
		} catch (e) {
			// not failures: they closed the share sheet, or tapped again while it was open
			if (!['AbortError', 'InvalidStateError'].includes((e as Error).name)) await copyLink();
		}
	}
	function fmt(ms: number | null) {
		if (ms == null) return '∞';
		const s = Math.ceil(ms / 1000);
		if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
		return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
	}

	let pollId: ReturnType<typeof setInterval>;
	let tickId: ReturnType<typeof setInterval>;
	onMount(() => {
		joinName = localStorage.getItem('bw_name') ?? ''; // prefill from the name you set on the home page
		refresh();
		pollId = setInterval(refresh, 1000);
		tickId = setInterval(() => (nowMs = Date.now()), 400);
	});
	onDestroy(() => {
		clearInterval(pollId);
		clearInterval(tickId);
		clearTimeout(popTimer);
	});
</script>

{#snippet complaint()}
	{#if err}
		{#key rejects}<div role="alert" class="text-[13px] text-center shake" style="color:#ff5f4d">{err}</div>{/key}
	{/if}
{/snippet}

<div class="relative min-h-screen text-white" style="background:#0a0a0c; font-family:'Archivo',sans-serif">
	{#if v && v.status === 'active' && v.players.length >= 2}
		<SplitBackground count={v.players.length} {colors} />
		<div class="absolute inset-0" style="background:rgba(10,10,12,.45)"></div>
	{/if}

	<div class="relative mx-auto w-full max-w-[440px] min-h-screen flex flex-col px-4">
		{#if notFound}
			<div class="flex-1 flex flex-col items-center justify-center gap-3 text-center">
				<div style="font-style:italic;font-weight:900;font-size:26px">Game not found</div>
				<a href="/" style="color:#5b8cff" class="text-sm tracking-widest">START A NEW ONE →</a>
			</div>
		{:else if !v}
			<div class="flex-1 flex items-center justify-center text-white/40">loading…</div>

		{:else if !v.joined && v.status === 'lobby' && v.players.length < v.rules.players}
			<!-- JOIN -->
			<div class="flex-1 flex flex-col justify-center gap-4">
				<div class="text-center">
					<div class="text-[11px] tracking-[0.4em] text-white/50">YOU'RE INVITED TO A</div>
					<div style="font-style:italic;font-weight:900;font-size:40px">BID WAR</div>
				</div>
				<div class="text-center text-sm text-white/50">
					{v.rules.pool} · {v.rules.players} players · ${v.rules.budget} each · {v.rules.mode}
				</div>
				<input bind:value={joinName} maxlength="16" placeholder="your name"
					class="w-full rounded-xl px-4 py-3 text-lg outline-none" style="background:#0e0e18;border:1px solid #23233a;font-style:italic;font-weight:700" />
				{@render complaint()}
				<button onclick={join} class="w-full py-4 rounded-xl active:scale-95 transition" style="background:#5b8cff;color:#0b0b12;font-weight:900;font-style:italic;font-size:18px">JOIN THE WAR</button>
			</div>

		{:else if !v.joined && v.status !== 'over'}
			<div class="flex-1 flex flex-col items-center justify-center gap-2 text-center">
				<div class="smash-in" style="font-style:italic;font-weight:900;font-size:24px">This game already started</div>
				<a href="/" style="color:#5b8cff" class="text-sm tracking-widest">START YOUR OWN →</a>
			</div>

		{:else if v.status === 'lobby'}
			<!-- LOBBY -->
			<div class="flex-1 flex flex-col justify-center gap-4 text-center">
				<!-- what you're here to draft — invitees land straight on this screen -->
				<div>
					<div class="text-[10px] tracking-[0.4em] text-white/40">BIDDING OVER</div>
					<div style="font-style:italic;font-weight:900;font-size:26px;line-height:1.1" class="mt-1">{v.rules.pool}</div>
				</div>
				<div class="text-[11px] tracking-[0.4em] text-white/50">WAITING FOR PLAYERS · {v.players.length}/{v.rules.players}</div>
				<div class="space-y-2 stagger">
					{#each v.players as p}
						<div class="rounded-xl px-4 py-3 flex items-center justify-between" style="background:#0e0e18;border:1px solid {p.color}">
							<span style="font-style:italic;font-weight:900;color:{p.color}">{p.name}{p.id === v.youId ? ' (you)' : ''}</span>
							<span class="text-[11px] text-white/40 tracking-widest">IN</span>
						</div>
					{/each}
					{#each Array(v.rules.players - v.players.length) as _}
						<div class="rounded-xl px-4 py-3 text-white/25 text-sm" style="background:rgba(255,255,255,.03);border:1px dashed #23233a">empty seat</div>
					{/each}
				</div>
				<button onclick={copyLink} class="w-full py-4 rounded-xl active:scale-95 transition" style="background:#5b8cff;color:#0b0b12;font-weight:900;font-style:italic">{copied ? 'COPIED ✓' : 'COPY INVITE LINK'}</button>
				{@render complaint()}
				{#if v.isHost && v.players.length >= 2}
					<button onclick={startNow} class="w-full py-3 rounded-xl text-sm tracking-[0.2em] font-bold" style="background:rgba(255,255,255,.08)">START NOW ({v.players.length})</button>
				{/if}
				<div class="text-[11px] {err ? 'text-white/70' : 'text-white/25'} break-all select-all">{page.url.href}</div>
			</div>

		{:else if v.status === 'over'}
			<!-- RESULTS — for anyone with the link, not just the players. No auto-winner. -->
			<div class="flex-1 flex flex-col py-6 gap-3">
				<div class="text-center">
					<div class="text-[11px] tracking-[0.4em] text-white/50">THE DRAFT IS DONE</div>
					<div style="font-style:italic;font-weight:900;font-size:30px">FINAL SQUADS</div>
				</div>
				<div class="flex-1 space-y-2 overflow-auto stagger">
					{#each v.players as p}
						<div class="rounded-2xl px-4 py-3" style="background:#0e0e18;border:1px solid {p.color}44">
							<div class="flex items-center justify-between">
								<span style="font-style:italic;font-weight:900;color:{p.color}">{p.name}{p.id === v.youId ? ' (you)' : ''}</span>
								<span class="text-[11px] text-white/40">${p.budget} left · {p.squad.length} drafted</span>
							</div>
							<ol class="mt-1.5 space-y-1">
								{#each p.squad as s, i}
									<li class="smash-left flex items-baseline gap-2 text-[14px]" style="animation-delay:{i * 0.035}s">
										<span class="tabular-nums w-4 shrink-0 text-[13px] font-bold text-white">{i + 1}</span>
										<span class="flex-1" style="color:{p.color}">{s.item}</span>
										<span class="tabular-nums shrink-0 text-[11px] text-white/40">${s.price}</span>
									</li>
								{/each}
							</ol>
						</div>
					{/each}
				</div>
				{@render complaint()}
				{#if err}<div class="text-[13px] text-center text-white/70 break-all select-all">{page.url.href}</div>{/if}
				<button onclick={shareSquads} class="press w-full py-4 rounded-xl" style="background:rgba(255,255,255,.08);font-weight:900;font-style:italic">{copied ? 'LINK COPIED ✓' : 'SHARE SQUADS'}</button>
				<a href="/" class="w-full py-4 rounded-xl text-center active:scale-95 transition" style="background:#5b8cff;color:#0b0b12;font-weight:900;font-style:italic">{v.joined ? 'NEW GAME' : 'START YOUR OWN'}</a>
			</div>

		{:else if v.round}
			{#if introDone}
			<div class="flex-1 flex flex-col" in:fly={{ y: 16, duration: 400 }}>
			<!-- ACTIVE ROUND -->
			<div class="pt-4 pb-3 text-center text-[11px] tracking-[0.3em] text-white/60">
				{v.rules.pool.toUpperCase()} · ROUND {v.roundsPlayed + 1}/{v.rules.rounds} · {v.round.mode.toUpperCase()}{v.round.solo ? ' · SOLO' : ''}
			</div>

			<!-- players -->
			<div class="grid grid-cols-2 gap-2 stagger">
				{#each v.players as p}
					{@const isLead = v.round.leaderId === p.id}
					{@const isTurn = v.round.turnId === p.id}
					<div class="rounded-xl px-3 py-2" style="background:rgba(14,14,24,.85);border:1px solid {isLead || isTurn ? p.color : '#23233a'}">
						<div class="flex items-center justify-between">
							<span class="truncate" style="font-style:italic;font-weight:900;color:{p.color}">{p.name}{p.id === v.youId ? '*' : ''}</span>
							<span class="text-sm font-bold">${p.budget}</span>
						</div>
						<div class="text-[10px] text-white/40 tracking-widest">
							{p.squad.length}{v.rules.spots != null ? `/${v.rules.spots}` : ''}
							{#if isLead}· <span style="color:{p.color}">LEADS</span>{:else if isTurn}· <span style="color:{p.color}">BIDDING</span>{:else if p.full}· FULL{:else if p.done}· OUT{/if}
						</div>
					</div>
				{/each}
			</div>

			<!-- item + bid -->
			<div class="flex-1 flex flex-col items-center justify-center">
				<div class="text-[10px] tracking-[0.3em] text-white/50 mb-1">ON THE BLOCK</div>
				{#key v.round.item}<div style="font-style:italic;font-weight:900;font-size:28px;text-align:center" class="mb-4 smash-in">{v.round.item}</div>{/key}
				{#if !v.round.solo}
					{@const leaderId = v.round.leaderId}
					{@const leadColor = v.players.find((p) => p.id === leaderId)?.color ?? '#3a3a4a'}
					<div class="w-32 h-32 rounded-full flex flex-col items-center justify-center ring-pulse" style="background:rgba(11,11,18,.85);border:3px solid {leadColor};--glow:{leadColor}">
						{#if v.round.mode === 'live'}
							{#key v.round.currentBid}<div class="punch" style="font-weight:900;font-style:italic;font-size:44px;line-height:1">${v.round.currentBid}</div>{/key}
							<div class="text-[9px] tracking-[0.2em] text-white/60">{v.round.leaderName ? `${v.round.leaderName} LEADS` : 'OPEN'}</div>
						{:else}
							<div style="font-weight:900;font-style:italic;font-size:20px">SEALED</div>
							<div class="text-[9px] tracking-[0.2em] text-white/60">{v.round.sealedCount}/{v.round.participantCount} IN</div>
						{/if}
					</div>
				{/if}
				<div class="mt-3 text-[11px] tracking-widest {v.round.yourTurn ? 'text-white' : 'text-white/40'}">
					{#if v.round.solo && v.round.yourTurn}{v.round.mustTake ? 'IT’S YOURS' : 'TAKE IT OR PASS'}{:else if v.round.yourTurn}YOUR MOVE{:else}{v.round.mode === 'silent' ? 'SEAL YOUR BID' : 'WAITING…'}{/if} — {fmt(msLeft)}
				</div>
			</div>

			<!-- controls -->
			<div class="pb-4 space-y-2">
				<!-- on top, so the buttons underneath stay put when it appears -->
				{@render complaint()}
				{#if v.round.solo}
					{#if v.round.yourTurn}
						{#if v.round.mustTake}
							<!-- nobody else needs anyone: tossing this strands your squad short, so no PASS -->
							<button onclick={take} class="press w-full py-4 rounded-lg font-bold" style="background:{me?.color ?? '#5b8cff'};color:#0b0b12;font-style:italic;font-weight:900" disabled={(me?.budget ?? 0) < 1}>TAKE · $1</button>
							<div class="text-center text-[11px] text-white/40 tracking-widest">
								only you have room left — {(v.rules.spots ?? 0) - (me?.squad.length ?? 0)} to fill, so this one's yours
							</div>
						{:else}
							<div class="grid grid-cols-2 gap-2">
								<button onclick={take} class="press py-4 rounded-lg font-bold" style="background:{me?.color ?? '#5b8cff'};color:#0b0b12;font-style:italic;font-weight:900" disabled={(me?.budget ?? 0) < 1}>TAKE · $1</button>
								<button onclick={pass} class="py-4 rounded-lg font-bold text-white/70" style="background:rgba(255,255,255,.08)">PASS IT ON</button>
							</div>
						{/if}
					{:else}
						<div class="text-center py-4 text-white/40 text-sm tracking-widest">{v.round.leaderName ?? 'A player'} is deciding…</div>
					{/if}
				{:else if v.round.mode === 'live'}
					{#if v.round.yourTurn}
						<div class="grid grid-cols-4 gap-2">
							{#each [1, 2] as inc}
								<button onclick={() => raise(v!.round!.currentBid + inc)} disabled={v.round.currentBid + inc > (me?.budget ?? 0)}
									class="press py-4 rounded-lg font-bold text-lg disabled:opacity-30" style="background:{me?.color ?? '#5b8cff'};color:#0b0b12;font-style:italic;font-weight:900">+${inc}</button>
							{/each}
							<div bind:this={bidBox} class="rounded-lg flex items-center overflow-hidden" style="border:2px solid {me?.color ?? '#5b8cff'}">
								<input type="number" inputmode="numeric" bind:value={custom} placeholder="$" aria-label="Your bid" onkeydown={(e) => e.key === 'Enter' && bidCustom()}
									class="w-full bg-transparent text-center outline-none py-4 text-lg" style="font-style:italic;font-weight:900;color:{me?.color ?? '#5b8cff'}" />
							</div>
							<button onclick={bidCustom}
								class="press py-4 rounded-lg font-bold text-lg {sending ? 'opacity-30' : ''}" style="background:{me?.color ?? '#5b8cff'};color:#0b0b12;font-style:italic;font-weight:900">BID</button>
						</div>
						{#if v.round.currentBid > 0}
							<button onclick={pass} class="w-full py-3 rounded-lg text-sm tracking-[0.3em] font-bold text-white/60" style="background:rgba(255,255,255,.06)">PASS</button>
						{:else}
							<div class="text-center text-[11px] text-white/40 tracking-widest">you open — bid at least $1</div>
						{/if}
					{:else}
						<!-- narrowing on `v` doesn't survive into the closure, hence the ?. -->
						<div class="text-center py-4 text-white/40 text-sm tracking-widest">waiting for {v.players.find(p => p.id === v?.round?.turnId)?.name ?? 'others'}…</div>
					{/if}
				{:else}
					<!-- silent -->
					{#if !v.round.canBid}
						<div class="w-full py-4 rounded-xl text-center text-white/40 text-sm tracking-widest" style="background:rgba(255,255,255,.04)">SITTING OUT — {me?.full ? 'squad full' : 'broke'}</div>
					{:else if v.round.youSealed}
						<div class="w-full py-4 rounded-xl text-center text-white/50 text-sm tracking-widest" style="background:rgba(255,255,255,.04)">LOCKED IN ✓ — {v.round.sealedCount}/{v.round.participantCount} sealed</div>
					{:else}
						<div bind:this={bidBox} class="flex items-center rounded-xl px-4" style="background:#0e0e18;border:1px solid #23233a">
							<span class="text-white/30 text-2xl" style="font-style:italic;font-weight:900">$</span>
							<input type="number" inputmode="numeric" bind:value={custom} placeholder="your bid" min="0" max={me?.budget} aria-label="Your sealed bid" onkeydown={(e) => e.key === 'Enter' && sealCustom()}
								class="w-full bg-transparent outline-none py-4 pl-2 text-2xl" style="font-style:italic;font-weight:900" />
							<span class="text-[11px] text-white/30 whitespace-nowrap">of ${me?.budget}</span>
						</div>
						<button onclick={sealCustom} class="press w-full py-4 rounded-xl {sending ? 'opacity-30' : ''}" style="background:{me?.color ?? '#5b8cff'};color:#0b0b12;font-weight:900;font-style:italic">LOCK IT IN</button>
						{#if v.round.currentBid > 0}
							<div class="text-center text-[11px] text-white/40 tracking-widest">tied at ${v.round.currentBid} — anything lower is a pass</div>
						{/if}
					{/if}
				{/if}

				<button onclick={() => (showBoard = !showBoard)} class="w-full py-2 rounded-lg text-[11px] tracking-[0.25em] text-white/40" style="background:rgba(255,255,255,.04)">▤ DRAFT BOARD</button>
			</div>
			</div>
			{/if}
		{/if}
	</div>

	<!-- win popup -->
	{#if popup}
		<!-- the last sale lands on the final screen: sit above its two buttons, not on them -->
		<div class="fixed inset-x-0 {v?.status === 'over' ? 'bottom-40' : 'bottom-28'} z-[60] flex justify-center px-4 pointer-events-none">
			<div class="relative" in:scale={{ start: 0.4, duration: 550, easing: elasticOut }} out:fly={{ y: 20, duration: 200 }}>
				<div class="burst absolute inset-0 rounded-[2rem] -z-10" style="background:{popup.color};opacity:.55"></div>
				<div class="rounded-2xl px-6 py-3 text-center shadow-2xl" style="background:#0b0b12;border:2px solid {popup.color}">
					<div class="text-[10px] tracking-[0.3em]" style="color:{popup.color}">SOLD</div>
					<div style="font-style:italic;font-weight:900;font-size:22px">{popup.item}</div>
					<div class="text-[13px] font-bold" style="color:{popup.color}">{popup.name}</div>
					<div class="text-[11px] text-white/40">{popup.price ? `$${popup.price}` : 'free'}</div>
				</div>
			</div>
		</div>
	{/if}

	<!-- draft board sheet -->
	{#if showBoard}{#if v}
		<button class="fixed inset-0 z-40" style="background:rgba(0,0,0,.55)" aria-label="close" onclick={() => (showBoard = false)}></button>
		<!-- capped short of the full height, so there's always backdrop left above it to tap -->
		<div class="smash-in fixed inset-x-0 bottom-0 z-50 mx-auto max-w-[440px] sm:max-w-3xl max-h-[85dvh] overflow-x-hidden overflow-y-auto overscroll-contain rounded-t-2xl px-4 pb-[max(1rem,env(safe-area-inset-bottom))]" style="background:#0b0b12;border-top:1px solid #23233a">
			<div class="sticky top-0 z-10 -mx-4 px-4 py-2 flex items-center justify-between" style="background:#0b0b12">
				<span class="text-[11px] tracking-[0.3em] text-white/60">DRAFT BOARD</span>
				<button onclick={() => (showBoard = false)} class="press min-h-11 px-4 rounded-lg text-[11px] tracking-[0.25em] font-bold text-white/70" style="background:rgba(255,255,255,.08)">CLOSE</button>
			</div>
			<div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
			{#each v.players as p}
				<div class="rounded-xl px-3 py-2" style="background:#0e0e18;border:1px solid #23233a">
					<div class="flex justify-between"><span style="font-style:italic;font-weight:900;color:{p.color}">{p.name}</span><span class="text-[11px] text-white/40">${p.budget} · {p.squad.length}{v.rules.spots != null ? `/${v.rules.spots}` : ''}</span></div>
					<ol class="mt-1 space-y-1">
						{#each p.squad as s, i}
							<li class="smash-left flex items-baseline gap-2 text-[14px]" style="animation-delay:{i * 0.035}s">
								<span class="tabular-nums w-4 shrink-0 text-[13px] font-bold text-white">{i + 1}</span>
								<span class="flex-1 min-w-0 wrap-break-word" style="color:{p.color}">{s.item}</span>
								<span class="tabular-nums shrink-0 text-[11px] text-white/40">${s.price}</span>
							</li>
						{/each}
						<!-- fixed squad size: show what's still open, so the board reads as a sheet to fill -->
						{#if v.rules.spots != null}
							{#each Array(Math.max(0, v.rules.spots - p.squad.length)) as _, i}
								<li class="flex items-baseline gap-2 text-[14px] text-white/25">
									<span class="tabular-nums w-4 shrink-0 text-[13px] font-bold text-white/25">{p.squad.length + i + 1}</span>
									<span class="flex-1">open</span>
								</li>
							{/each}
						{:else if p.squad.length === 0}
							<li class="text-[11px] text-white/25">—</li>
						{/if}
					</ol>
				</div>
			{/each}
			</div>
		</div>
	{/if}{/if}
</div>
