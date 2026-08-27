import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useState } from '@wordpress/element';
import { format } from 'date-fns';
import { DateField } from '../DateField';

/**
 * DateField's contract: `yyyy-MM-dd` in and out, the SITE's `date_format` rendering on the
 * trigger, a month grid whose weeks start on the site's `start_of_week` option (never a library
 * default - the calendar this field opens beside draws its columns from the same bootstrap
 * field), a legal empty value (the Bookings From/To filters mean "unbounded" by it), and a
 * popover that behaves around the overlays it will open inside - Escape peels back one layer
 * only.
 */

/** The field reads `startOfWeek` and `dateFormat` off the bootstrap, so every render primes both - explicitly. */
function prime( startOfWeek: 0 | 1 | 2 | 3 | 4 | 5 | 6, dateFormat = 'j M Y' ): void {
	( window as { reservantAdmin?: unknown } ).reservantAdmin = {
		restRoot: '/wp-json/',
		nonce: 'test-nonce',
		caps: [],
		currency: 'EUR',
		timezone: 'Europe/Athens',
		granularityMin: 5,
		startOfWeek,
		dateFormat,
		timeFormat: 'H:i',
	};
}

// Monday and `j M Y` ("24 Aug 2026"): the values the Europe/Athens site under test actually
// stores. The week-start and date-format tests below re-prime per case.
beforeEach( () => prime( 1 ) );

/** A controlled harness, since the field is controlled like every other control here. */
function Harness( { initial, onChange }: { initial: string; onChange: ( value: string ) => void } ) {
	const [ value, setValue ] = useState( initial );
	return (
		<DateField
			label="From"
			value={ value }
			onChange={ ( next ) => {
				setValue( next );
				onChange( next );
			} }
		/>
	);
}

describe( 'DateField', () => {
	it( 'shows the stored yyyy-MM-dd in the site\'s date_format, on a trigger the label points at', () => {
		render( <DateField label="From" value="2026-08-24" onChange={ () => {} } /> );

		const trigger = screen.getByLabelText( 'From' );
		expect( trigger ).toHaveTextContent( '24 Aug 2026' );
		expect( trigger ).toHaveAttribute( 'aria-expanded', 'false' );
		// The machine value rides on the trigger's own DOM `value`: the text above is a
		// rendering the owner can change, and what is STORED must stay readable beside it.
		expect( trigger ).toHaveValue( '2026-08-24' );
	} );

	it( 'renders the trigger in the site\'s own date_format, for more than one value of it', () => {
		// Two stored formats, because a single one cannot tell "converts the option" apart from
		// "hardcodes the rendering that happens to match" - the state this field shipped in.
		const cases: { dateFormat: string; shown: string }[] = [
			{ dateFormat: 'd/m/Y', shown: '24/08/2026' },
			{ dateFormat: 'F j, Y', shown: 'August 24, 2026' },
		];
		for ( const { dateFormat, shown } of cases ) {
			prime( 1, dateFormat );
			const { unmount } = render( <DateField label="From" value="2026-08-24" onChange={ () => {} } /> );
			expect( screen.getByLabelText( 'From' ) ).toHaveTextContent( shown );
			unmount();
		}
	} );

	it( 'round-trips: picking a day returns yyyy-MM-dd and updates the trigger', async () => {
		const onChange = jest.fn();
		render( <Harness initial="2026-08-24" onChange={ onChange } /> );

		const trigger = screen.getByLabelText( 'From' );
		fireEvent.click( trigger );
		expect( trigger ).toHaveAttribute( 'aria-expanded', 'true' );

		const dialog = screen.getByRole( 'dialog' );
		// Focus moves into the popover on open (react-day-picker's autoFocus).
		await waitFor( () => expect( dialog.contains( document.activeElement ) ).toBe( true ) );

		fireEvent.click( screen.getByText( '15' ) );

		expect( onChange ).toHaveBeenCalledWith( '2026-08-15' );
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		expect( trigger ).toHaveTextContent( '15 Aug 2026' );
		// Focus returns to the trigger on close.
		expect( trigger ).toHaveFocus();
	} );

	it( 'treats empty as a value: placeholder shown, no stale selection, still pickable', () => {
		const onChange = jest.fn();
		render( <Harness initial="" onChange={ onChange } /> );

		const trigger = screen.getByLabelText( 'From' );
		expect( trigger ).toHaveTextContent( 'Choose a date' );
		// Nothing to clear when there is nothing chosen.
		expect( screen.queryByRole( 'button', { name: 'Clear' } ) ).not.toBeInTheDocument();

		fireEvent.click( trigger );
		fireEvent.click( screen.getByText( '15' ) );

		// An empty field opens on the current month, so the pick lands there.
		expect( onChange ).toHaveBeenCalledWith( `${ format( new Date(), 'yyyy-MM' ) }-15` );
	} );

	it( 'clears back to empty, because empty means "unbounded" on the Bookings filters', () => {
		const onChange = jest.fn();
		render( <Harness initial="2026-08-24" onChange={ onChange } /> );

		fireEvent.click( screen.getByRole( 'button', { name: 'Clear' } ) );

		expect( onChange ).toHaveBeenCalledWith( '' );
		expect( screen.getByLabelText( 'From' ) ).toHaveTextContent( 'Choose a date' );
	} );

	it( 'closes on Escape, returns focus, and keeps the press from the document', async () => {
		render( <DateField label="From" value="2026-08-24" onChange={ () => {} } /> );

		const trigger = screen.getByLabelText( 'From' );
		fireEvent.click( trigger );
		const dialog = screen.getByRole( 'dialog' );
		await waitFor( () => expect( dialog.contains( document.activeElement ) ).toBe( true ) );

		// A drawer or modal underneath listens for Escape on the document (see feedback.tsx's
		// Modal); the field must consume the press so one Escape peels back one layer.
		const documentListener = jest.fn();
		document.addEventListener( 'keydown', documentListener );
		fireEvent.keyDown( document.activeElement as Element, { key: 'Escape' } );
		document.removeEventListener( 'keydown', documentListener );

		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		expect( trigger ).toHaveFocus();
		expect( documentListener ).not.toHaveBeenCalled();
	} );

	it( 'renders a value it cannot parse verbatim rather than rewriting or crashing', () => {
		render( <DateField label="From" value="not-a-date" onChange={ () => {} } /> );
		expect( screen.getByLabelText( 'From' ) ).toHaveTextContent( 'not-a-date' );
	} );

	it( 'starts the month grid\'s weeks on the site\'s start_of_week option, for more than one value of it', () => {
		// Two values, because a single one cannot tell "reads the option" apart from "hardcodes
		// the day that happens to match" - which is exactly the state this field was in.
		const cases: { startOfWeek: 0 | 1; firstColumn: string }[] = [
			{ startOfWeek: 1, firstColumn: 'Mo' },
			{ startOfWeek: 0, firstColumn: 'Su' },
		];
		for ( const { startOfWeek, firstColumn } of cases ) {
			prime( startOfWeek );
			const { container, unmount } = render(
				<DateField label="From" value="2026-08-24" onChange={ () => {} } />
			);
			fireEvent.click( screen.getByLabelText( 'From' ) );

			const weekdays = container.querySelectorAll( '.rv-cal__weekday' );
			expect( weekdays ).toHaveLength( 7 );
			expect( weekdays[ 0 ] ).toHaveTextContent( firstColumn );
			unmount();
		}
	} );
} );
