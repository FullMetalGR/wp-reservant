import { useLayoutEffect } from '@wordpress/element';
import type { RefObject } from 'react';

/**
 * The popover plumbing every dropdown field shares.
 *
 * This lived in `DateField.tsx` while that field and `TimeField` were the only callers - two was
 * below the threshold at which plumbing earns a file of its own. `Combobox` made three, and a
 * suggestion list importing its positioning from a date picker is an import the next reader
 * rightly refuses to believe.
 */

/**
 * The chevron the picker triggers wear. Drawn rather than typed for the reason `CloseIcon` is:
 * the obvious characters are not ASCII, which tracked files here do not allow.
 */
export function CaretIcon() {
	return (
		<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
			<path d="M2.5 4.5l3.5 3.5 3.5-3.5" />
		</svg>
	);
}

/**
 * Pins an open popover to its trigger with viewport coordinates.
 *
 * The popover element stays in the field's own DOM (so the cascade, the theme attribute and the
 * one-class nesting all still apply) but is positioned `fixed`, because the drawer and modal
 * bodies scroll (`.rv-overlay__body { overflow: auto }`) and an absolutely-positioned popover
 * inside a scrolling body is clipped at its edge - it would open into a place the operator has
 * to scroll the form to see. Fixed positioning resolves against the viewport, and nothing in the
 * containing chain declares a transform, filter, `contain` or `will-change` - not our shell or
 * overlays, and not wp-admin's `#wpwrap` chain - so no ancestor becomes a containing block and
 * swallows it. (That audit is the hook's standing assumption: an ancestor gaining any of those
 * properties would silently move every popover.) The coordinates written here are measurements
 * of where the trigger currently sits, not styling - the look stays in `_patterns.scss`.
 *
 * Repositions on every scroll (capture phase, because element scrolls do not bubble - a bubbling
 * listener would never hear the drawer body) and on resize, and opens upward when the space
 * below the trigger has run out.
 */
export function useAnchoredPopover(
	open: boolean,
	trigger: RefObject< HTMLElement >,
	popover: RefObject< HTMLElement >
): void {
	useLayoutEffect( () => {
		if ( ! open ) {
			return;
		}
		const place = (): void => {
			const anchor = trigger.current;
			const pop = popover.current;
			if ( ! anchor || ! pop ) {
				return;
			}
			const rect = anchor.getBoundingClientRect();
			pop.style.minWidth = `${ rect.width }px`;
			const gap = 4;
			const openUp = rect.bottom + gap + pop.offsetHeight > window.innerHeight && rect.top - gap - pop.offsetHeight >= 0;
			pop.style.top = `${ openUp ? rect.top - gap - pop.offsetHeight : rect.bottom + gap }px`;
			pop.style.left = `${ Math.max( 8, Math.min( rect.left, window.innerWidth - pop.offsetWidth - 8 ) ) }px`;
		};
		place();
		window.addEventListener( 'resize', place );
		document.addEventListener( 'scroll', place, true );
		return () => {
			window.removeEventListener( 'resize', place );
			document.removeEventListener( 'scroll', place, true );
		};
	}, [ open, trigger, popover ] );
}
