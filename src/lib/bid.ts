// Reads an amount somebody typed. The engine ignores a raise it can't take and clamps a sealed
// bid to the budget, both without a word, so the page checks here first and can say why.
// `min` is the lowest amount that counts: currentBid + 1 live, 0 sealed.
export function readBid(
	typed: string | number | null | undefined,
	min: number,
	budget: number
): { amount: number } | { error: string } {
	// Number('') and Number(null) are both 0, which would make an empty box a real bid
	if (typed == null || String(typed).trim() === '') return { error: 'Type an amount first' };
	const amount = Number(typed);
	if (!Number.isInteger(amount)) return { error: 'Whole dollars only' };
	if (amount > budget) return { error: `You only have $${budget}` };
	if (amount < min) return { error: `Bid at least $${min}` };
	return { amount };
}
