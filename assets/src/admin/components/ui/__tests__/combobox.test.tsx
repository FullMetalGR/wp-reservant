import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ComboboxControl } from '../Combobox';

/**
 * Combobox's positioning contract: the suggestion list is pinned to the input with viewport
 * coordinates so a scrolling drawer body cannot clip it (the Staff edit form is moving into
 * exactly such a drawer).
 *
 * What these tests can and cannot prove: jsdom does no layout and loads no stylesheet, so the
 * clipping itself - `overflow: auto` swallowing an absolutely-positioned child - cannot be
 * expressed here, and neither can `.rv-combo__list`'s `position: fixed` be read off a computed
 * style. What CAN be proven is the mechanism that makes fixed positioning correct: the open
 * list gets inline viewport coordinates measured from the input's rect (not document-flow
 * offsets), and those coordinates are rewritten when the surrounding drawer body scrolls -
 * through a capture-phase listener, which is the only kind that can hear an element scroll,
 * because element scrolls do not bubble.
 */

const OPTIONS = [
	{ label: 'Alice Admin', value: '1' },
	{ label: 'Bob Barista', value: '2' },
	{ label: 'Carol Colourist', value: '3' },
];

function rectAt( top: number, left: number, width = 200, height = 30 ): DOMRect {
	return {
		top,
		left,
		width,
		height,
		bottom: top + height,
		right: left + width,
		x: left,
		y: top,
		toJSON: () => ( {} ),
	} as DOMRect;
}

/** The field rendered inside a stand-in for `.rv-overlay__body` - the scrolling drawer body. */
function renderInDrawerBody( onChange: ( value: string | null ) => void = () => {} ) {
	render(
		<div data-testid="drawer-body" style={ { overflow: 'auto', height: '200px' } }>
			<ComboboxControl label="Linked WP user" value={ null } options={ OPTIONS } onChange={ onChange } />
		</div>
	);
	return screen.getByRole( 'combobox' );
}

describe( 'ComboboxControl popover positioning', () => {
	it( 'positions the open list from the input viewport rect, sized at least to the input', () => {
		const input = renderInDrawerBody();
		input.getBoundingClientRect = () => rectAt( 100, 50 );

		fireEvent.focus( input );

		const list = screen.getByRole( 'listbox' );
		// bottom (130) + the 4px gap: viewport coordinates, not offsets inside the drawer body.
		expect( list.style.top ).toBe( '134px' );
		expect( list.style.left ).toBe( '50px' );
		expect( list.style.minWidth ).toBe( '200px' );
	} );

	it( 'repositions when the drawer body scrolls and when the window resizes', () => {
		const input = renderInDrawerBody();
		input.getBoundingClientRect = () => rectAt( 100, 50 );

		fireEvent.focus( input );
		const list = screen.getByRole( 'listbox' );
		expect( list.style.top ).toBe( '134px' );

		// The drawer body scrolls 60px; the input now sits higher in the viewport. Scroll events
		// do not bubble, so only the capture-phase listener the hook installs can hear this.
		input.getBoundingClientRect = () => rectAt( 40, 50 );
		fireEvent.scroll( screen.getByTestId( 'drawer-body' ) );
		expect( list.style.top ).toBe( '74px' );

		input.getBoundingClientRect = () => rectAt( 250, 50 );
		fireEvent( window, new Event( 'resize' ) );
		expect( list.style.top ).toBe( '284px' );
	} );

	it( 'opens upward when the viewport below the input has run out', () => {
		// jsdom reports every element 0px tall; give the list a height so the flip has numbers.
		const offsetHeight = jest
			.spyOn( HTMLElement.prototype, 'offsetHeight', 'get' )
			.mockReturnValue( 240 );
		try {
			const input = renderInDrawerBody();
			// window.innerHeight is 768 in jsdom: 730 + 4 + 240 will not fit below.
			input.getBoundingClientRect = () => rectAt( 700, 50 );

			fireEvent.focus( input );

			// top (700) - gap (4) - list height (240): above the trigger, still on screen.
			expect( screen.getByRole( 'listbox' ).style.top ).toBe( '456px' );
		} finally {
			offsetHeight.mockRestore();
		}
	} );

	it( 'changes positioning only: picking a suggestion still returns its value and closes', () => {
		const onChange = jest.fn();
		const input = renderInDrawerBody( onChange );

		fireEvent.focus( input );
		fireEvent.change( input, { target: { value: 'bob' } } );
		expect( screen.getAllByRole( 'option' ) ).toHaveLength( 1 );

		fireEvent.mouseDown( screen.getByRole( 'option', { name: 'Bob Barista' } ) );

		expect( onChange ).toHaveBeenCalledWith( '2' );
		expect( screen.queryByRole( 'listbox' ) ).not.toBeInTheDocument();
	} );
} );
