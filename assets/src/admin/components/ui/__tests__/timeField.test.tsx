import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useState } from '@wordpress/element';
import { TimeField } from '../TimeField';

/**
 * TimeField's contract: `HH:mm` in and out, the FACE in the site's own `time_format`, the list
 * stepped at the site's booking granularity, a stored off-granularity value displayed and kept
 * rather than snapped, and the listbox keyboard behaviour - arrows, type-ahead jump, Enter,
 * Escape, focus back on the trigger.
 *
 * The base suite primes `time_format` to `H:i` - the 24-hour spelling under which the display
 * text and the machine value coincide, so every assertion below reads one string and means both.
 * The display-split suite at the bottom primes 12-hour formats to hold the two apart: two
 * different stored options per behaviour, because a single value cannot tell "reads the option"
 * from "hardcodes the output that happens to match".
 */

function prime( granularityMin: number, timeFormat = 'H:i' ): void {
	( window as { reservantAdmin?: unknown } ).reservantAdmin = {
		restRoot: '/wp-json/',
		nonce: 'test-nonce',
		caps: [],
		currency: 'EUR',
		timezone: 'Europe/Athens',
		granularityMin,
		timeFormat,
	};
}

function Harness( { initial, onChange }: { initial: string; onChange: ( value: string ) => void } ) {
	const [ value, setValue ] = useState( initial );
	return (
		<TimeField
			label="Start"
			value={ value }
			onChange={ ( next ) => {
				setValue( next );
				onChange( next );
			} }
		/>
	);
}

function optionTexts(): string[] {
	return screen.getAllByRole( 'option' ).map( ( option ) => option.textContent );
}

function activeText( container: HTMLElement ): string | null | undefined {
	return container.querySelector( '[data-active="true"]' )?.textContent;
}

describe( 'TimeField', () => {
	beforeEach( () => prime( 15 ) );

	it( 'shows the stored HH:mm on a trigger the label points at', () => {
		render( <TimeField label="Start" value="09:00" onChange={ () => {} } /> );

		const trigger = screen.getByLabelText( 'Start' );
		expect( trigger ).toHaveTextContent( '09:00' );
		expect( trigger ).toHaveAttribute( 'aria-expanded', 'false' );
	} );

	it( 'offers the full 24h day stepped at the site granularity', () => {
		render( <TimeField label="Start" value="09:00" onChange={ () => {} } /> );
		fireEvent.click( screen.getByLabelText( 'Start' ) );

		const options = optionTexts();
		expect( options ).toHaveLength( 96 );
		expect( options[ 0 ] ).toBe( '00:00' );
		expect( options[ 95 ] ).toBe( '23:45' );
		expect( options ).toContain( '09:15' );
		expect( options ).not.toContain( '09:07' );
	} );

	it( 'reads granularityMin from the bootstrap: 5 minutes means 288 entries', () => {
		prime( 5 );
		render( <TimeField label="Start" value="09:00" onChange={ () => {} } /> );
		fireEvent.click( screen.getByLabelText( 'Start' ) );

		expect( screen.getAllByRole( 'option' ) ).toHaveLength( 288 );
	} );

	it( 'round-trips: choosing an entry returns its HH:mm and closes', () => {
		const onChange = jest.fn();
		render( <Harness initial="09:00" onChange={ onChange } /> );

		const trigger = screen.getByLabelText( 'Start' );
		fireEvent.click( trigger );
		fireEvent.mouseDown( screen.getByRole( 'option', { name: '09:45' } ) );

		expect( onChange ).toHaveBeenCalledWith( '09:45' );
		expect( screen.queryByRole( 'listbox' ) ).not.toBeInTheDocument();
		expect( trigger ).toHaveTextContent( '09:45' );
		expect( trigger ).toHaveFocus();
	} );

	it( 'displays a stored off-granularity value faithfully instead of snapping it', () => {
		const onChange = jest.fn();
		render( <Harness initial="09:37" onChange={ onChange } /> );

		// The trigger shows the row as stored - a save the operator thinks is unrelated must
		// never move a time nobody touched.
		const trigger = screen.getByLabelText( 'Start' );
		expect( trigger ).toHaveTextContent( '09:37' );

		fireEvent.click( trigger );

		// One extra entry, spliced into its chronological place, marked as the chosen one.
		const options = optionTexts();
		expect( options ).toHaveLength( 97 );
		expect( options.indexOf( '09:37' ) ).toBe( options.indexOf( '09:30' ) + 1 );
		expect( screen.getByRole( 'option', { name: '09:37' } ) ).toHaveAttribute( 'aria-selected', 'true' );

		// Re-choosing it is a no-op round-trip, not a snap.
		fireEvent.mouseDown( screen.getByRole( 'option', { name: '09:37' } ) );
		expect( onChange ).toHaveBeenCalledWith( '09:37' );
	} );

	it( 'moves with arrows from the stored value and chooses with Enter', () => {
		const onChange = jest.fn();
		const { container } = render( <Harness initial="09:00" onChange={ onChange } /> );

		const trigger = screen.getByLabelText( 'Start' );
		fireEvent.click( trigger );

		const listbox = screen.getByRole( 'listbox' );
		// The list holds focus while open; the highlight starts on the stored value.
		expect( listbox ).toHaveFocus();
		expect( activeText( container ) ).toBe( '09:00' );

		fireEvent.keyDown( listbox, { key: 'ArrowDown' } );
		expect( activeText( container ) ).toBe( '09:15' );
		fireEvent.keyDown( listbox, { key: 'Enter' } );

		expect( onChange ).toHaveBeenCalledWith( '09:15' );
		expect( screen.queryByRole( 'listbox' ) ).not.toBeInTheDocument();
		expect( trigger ).toHaveFocus();
	} );

	it( 'jumps on type-ahead rather than filtering the day away', () => {
		const onChange = jest.fn();
		const { container } = render( <Harness initial="09:00" onChange={ onChange } /> );

		fireEvent.click( screen.getByLabelText( 'Start' ) );
		const listbox = screen.getByRole( 'listbox' );

		fireEvent.keyDown( listbox, { key: '1' } );
		fireEvent.keyDown( listbox, { key: '4' } );
		expect( activeText( container ) ).toBe( '14:00' );
		// The whole day is still on screen - typing narrowed nothing.
		expect( screen.getAllByRole( 'option' ) ).toHaveLength( 96 );

		fireEvent.keyDown( listbox, { key: 'Enter' } );
		expect( onChange ).toHaveBeenCalledWith( '14:00' );
	} );

	it( 'pads a lone digit, so "9" lands on 09:00', () => {
		const { container } = render( <TimeField label="Start" value="00:00" onChange={ () => {} } /> );

		fireEvent.click( screen.getByLabelText( 'Start' ) );
		fireEvent.keyDown( screen.getByRole( 'listbox' ), { key: '9' } );

		expect( activeText( container ) ).toBe( '09:00' );
	} );

	it( 'closes on Escape without choosing, and keeps the press from the document', () => {
		const onChange = jest.fn();
		render( <TimeField label="Start" value="09:00" onChange={ onChange } /> );

		const trigger = screen.getByLabelText( 'Start' );
		fireEvent.click( trigger );

		// The drawer this field will sit inside listens for Escape on the document (see
		// feedback.tsx's Modal); one press must close the list, not the drawer around it.
		const documentListener = jest.fn();
		document.addEventListener( 'keydown', documentListener );
		fireEvent.keyDown( screen.getByRole( 'listbox' ), { key: 'Escape' } );
		document.removeEventListener( 'keydown', documentListener );

		expect( onChange ).not.toHaveBeenCalled();
		expect( screen.queryByRole( 'listbox' ) ).not.toBeInTheDocument();
		expect( trigger ).toHaveFocus();
		expect( documentListener ).not.toHaveBeenCalled();
	} );

	it( 'shows a placeholder for the empty value and starts the highlight at the top', () => {
		const { container } = render( <TimeField label="Start" value="" onChange={ () => {} } /> );

		const trigger = screen.getByLabelText( 'Start' );
		expect( trigger ).toHaveTextContent( 'Choose a time' );

		fireEvent.click( trigger );
		expect( activeText( container ) ).toBe( '00:00' );
	} );
} );

/**
 * The display split: the site's `time_format` on the face, the machine `HH:mm` on the wire and
 * on the trigger's DOM value - the `DateField` precedent. Every test here runs against a
 * 12-hour format precisely because that is where the two spellings come apart.
 */
describe( 'TimeField - site time_format on the face, HH:mm on the wire', () => {
	it.each( [
		[ 'H:i', '14:30' ],
		[ 'g:i a', '2:30 pm' ],
	] )( 'spells the stored 14:30 the way time_format %s says', ( timeFormat, shown ) => {
		prime( 15, timeFormat );
		render( <TimeField label="Start" value="14:30" onChange={ () => {} } /> );

		const trigger = screen.getByLabelText( 'Start' );
		expect( trigger ).toHaveTextContent( shown );
		// The machine value stays readable on the DOM regardless of the owner's spelling.
		expect( trigger ).toHaveValue( '14:30' );
	} );

	it( 'lists the day in the site spelling but returns the machine HH:mm', () => {
		prime( 15, 'g:i a' );
		const onChange = jest.fn();
		render( <Harness initial="09:00" onChange={ onChange } /> );

		fireEvent.click( screen.getByLabelText( 'Start' ) );

		// The face is the owner's clock - the fixed 24-hour one is gone entirely.
		expect( screen.getByRole( 'option', { name: '2:30 pm' } ) ).toBeInTheDocument();
		expect( screen.queryByRole( 'option', { name: '14:30' } ) ).not.toBeInTheDocument();

		fireEvent.mouseDown( screen.getByRole( 'option', { name: '2:30 pm' } ) );
		expect( onChange ).toHaveBeenCalledWith( '14:30' );
		expect( screen.getByLabelText( 'Start' ) ).toHaveValue( '14:30' );
	} );

	it( 'keeps an off-granularity stored value byte-identical behind a 12-hour face', () => {
		prime( 15, 'g:i a' );
		const onChange = jest.fn();
		render( <Harness initial="09:37" onChange={ onChange } /> );

		const trigger = screen.getByLabelText( 'Start' );
		expect( trigger ).toHaveTextContent( '9:37 am' );
		expect( trigger ).toHaveValue( '09:37' );

		fireEvent.click( trigger );
		expect( screen.getByRole( 'option', { name: '9:37 am' } ) ).toHaveAttribute( 'aria-selected', 'true' );

		// Re-picking the spliced entry hands back the stored machine value, not a re-parse of
		// the display string.
		fireEvent.mouseDown( screen.getByRole( 'option', { name: '9:37 am' } ) );
		expect( onChange ).toHaveBeenCalledWith( '09:37' );
	} );

	it( 'type-ahead chases the display: "9" lands on 9:00 am', () => {
		prime( 15, 'g:i a' );
		const { container } = render( <TimeField label="Start" value="00:00" onChange={ () => {} } /> );

		fireEvent.click( screen.getByLabelText( 'Start' ) );
		fireEvent.keyDown( screen.getByRole( 'listbox' ), { key: '9' } );

		expect( container.querySelector( '[data-active="true"]' )?.textContent ).toBe( '9:00 am' );
	} );

	it( 'type-ahead still answers the machine clock: "14" lands on 2:00 pm', () => {
		prime( 15, 'g:i a' );
		const { container } = render( <TimeField label="Start" value="00:00" onChange={ () => {} } /> );

		fireEvent.click( screen.getByLabelText( 'Start' ) );
		const listbox = screen.getByRole( 'listbox' );
		fireEvent.keyDown( listbox, { key: '1' } );
		fireEvent.keyDown( listbox, { key: '4' } );

		expect( container.querySelector( '[data-active="true"]' )?.textContent ).toBe( '2:00 pm' );
	} );
} );
