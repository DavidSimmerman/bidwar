/**
 * Shakes a box whose contents were refused. Same moves as `.shake` in app.css, but on the node
 * itself: re-keying it to replay the class would remount the input and drop the keyboard.
 */
export function shake(box: HTMLElement | undefined) {
	if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
	box?.animate(
		[0, -6, 5, -3, 2, 0].map((x) => ({ transform: `translateX(${x}px)` })),
		{ duration: 320, easing: 'ease-in-out' }
	);
}
