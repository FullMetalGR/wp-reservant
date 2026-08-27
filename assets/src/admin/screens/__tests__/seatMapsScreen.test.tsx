import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { apiFetch } from '../../api/client';
import { ToastProvider } from '../../components/Toasts';
import { ApiError } from '../../../shared';
import { SeatMapsScreen, resetSeatMapLocks } from '../SeatMapsScreen';

jest.mock( '../../api/client', () => ( {
	...jest.requireActual( '../../api/client' ),
	apiFetch: jest.fn(),
} ) );

const mockedApiFetch = apiFetch as jest.MockedFunction< typeof apiFetch >;

// `ToastProvider`'s `SnackbarList` animates via framer-motion, which calls `window.scrollTo()` -
// unimplemented in jsdom. Same stub as `staffScreenExceptions.test.tsx`.
window.scrollTo = jest.fn();

function renderWithClient( ui: ReactElement ) {
	const queryClient = new QueryClient( { defaultOptions: { queries: { retry: false }, mutations: { retry: false } } } );
	return render(
		<QueryClientProvider client={ queryClient }>
			<ToastProvider>{ ui }</ToastProvider>
		</QueryClientProvider>
	);
}

/**
 * THE WIRE SHAPE, not a hand-written approximation of the TypeScript type.
 *
 * A literal transcription of what `GET /admin/seat-maps` puts on the wire since the grid editor:
 * the envelope `{seat_maps: [...]}`, each row built by `SeatMapsAdminController::present()` -
 * `id`/`name` plus `grid` off the map row, `zones` from `zonesForMap()` and `seats` from
 * `seatsForMap()` (`seat_label`, boolean `named`, `sort_row`/`sort_col`, nullable `zone_id`,
 * reading order; only seats exist - the Main Hall's centre column 1 is simply absent).
 *
 * Its counterpart on the server side is `AdminCatalogTest`, which asserts against a REAL request
 * that this is in fact the shape PHP emits - this test alone could only ever confirm a fixture
 * against itself.
 */
function seatMapsWireResponse() {
	return {
		seat_maps: [
			{
				id: 1,
				name: 'Main Hall',
				grid: { rows: 2, cols: 3 },
				zones: [ { id: 31, seat_map_id: 1, name: 'VIP', palette_slot: 2, kind: 'percent', amount: 20 } ],
				seats: [
					{ id: 10, seat_map_id: 1, seat_label: 'A1', named: false, sort_row: 0, sort_col: 0, zone_id: 31 },
					{ id: 12, seat_map_id: 1, seat_label: 'A2', named: false, sort_row: 0, sort_col: 2, zone_id: null },
					{ id: 13, seat_map_id: 1, seat_label: 'B1', named: false, sort_row: 1, sort_col: 0, zone_id: null },
					{ id: 15, seat_map_id: 1, seat_label: 'Box 1', named: true, sort_row: 1, sort_col: 2, zone_id: null },
				],
			},
			{
				id: 2,
				name: 'Balcony',
				grid: { rows: 1, cols: 2 },
				zones: [],
				seats: [
					{ id: 20, seat_map_id: 2, seat_label: 'A1', named: false, sort_row: 0, sort_col: 0, zone_id: null },
					{ id: 21, seat_map_id: 2, seat_label: 'A2', named: false, sort_row: 0, sort_col: 1, zone_id: null },
				],
			},
		],
	};
}

/** Routes the two GETs the screen makes; individual tests override the write paths. */
function stubReads(): void {
	mockedApiFetch.mockImplementation( ( path ) => {
		if ( '/admin/settings' === path ) {
			return Promise.resolve( { currency: 'EUR' } );
		}
		if ( '/admin/seat-maps' === path ) {
			return Promise.resolve( seatMapsWireResponse() );
		}
		return Promise.reject( new Error( `Unstubbed path: ${ String( path ) }` ) );
	} );
}

beforeEach( () => {
	resetSeatMapLocks();
	window.location.hash = '';
	mockedApiFetch.mockReset();
	stubReads();
} );

describe( 'SeatMapsScreen - the catalog list', () => {
	it( 'renders a seat and zone count per map', async () => {
		renderWithClient( <SeatMapsScreen /> );

		const mainHall = await screen.findByRole( 'button', { name: 'Main Hall' } );
		const row = mainHall.closest( 'tr' );
		expect( row ).not.toBeNull();

		expect( within( row as HTMLElement ).getByText( '4' ) ).toBeInTheDocument();
		expect( within( row as HTMLElement ).getByText( '1' ) ).toBeInTheDocument();
		expect( within( row as HTMLElement ).getByText( 'Editable' ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Balcony' } ) ).toBeInTheDocument();
	} );
} );

describe( "SeatMapsScreen - the map's own page seeds the editor from the stored row", () => {
	it( 'draws every seat as a labelled cell and the absent column as empty tiles', async () => {
		renderWithClient( <SeatMapsScreen id="1" /> );

		// The four seats by their stored labels, the override included.
		expect( await screen.findByRole( 'button', { name: 'A1' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'A2' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'B1' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Box 1' } ) ).toBeInTheDocument();

		// The centre column is dark floor: two empty, still-paintable tiles.
		expect( screen.getByRole( 'button', { name: 'Empty tile, row 1, column 2' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Empty tile, row 2, column 2' } ) ).toBeInTheDocument();

		// The zone wears its paint, and the resolved modifier shows (legend and zone panel both).
		expect( screen.getByRole( 'button', { name: 'A1' } ) ).toHaveClass( 'rv-seat--zone-2' );
		expect( screen.getAllByText( /\+20%/ ).length ).toBeGreaterThan( 0 );
	} );

	it( 'renames live: painting a seat into the gap renumbers its right-hand neighbour', async () => {
		renderWithClient( <SeatMapsScreen id="1" /> );
		await screen.findByRole( 'button', { name: 'A1' } );

		fireEvent.click( screen.getByRole( 'button', { name: 'Seats' } ) );
		fireEvent.pointerDown( screen.getByRole( 'button', { name: 'Empty tile, row 1, column 2' } ) );

		// The new seat takes A2 and the old A2 becomes A3 before any save - live recompute is
		// the settled behaviour, safe because an editable map has no claims watching.
		expect( screen.getByRole( 'button', { name: 'A3' } ) ).toBeInTheDocument();
		expect( screen.getByText( '5 seats.' ) ).toBeInTheDocument();
	} );

	it( 'the seat brush toggles on press but never unpaints on a drag sweep', async () => {
		renderWithClient( <SeatMapsScreen id="1" /> );
		await screen.findByRole( 'button', { name: 'A1' } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Seats' } ) );

		// A press on an existing seat removes it...
		fireEvent.pointerDown( screen.getByRole( 'button', { name: 'B1' } ) );
		expect( screen.queryByRole( 'button', { name: 'B1' } ) ).not.toBeInTheDocument();
		expect( screen.getByText( '3 seats.' ) ).toBeInTheDocument();

		// ...but dragging across a seat leaves it painted (buttons: 1 marks a held primary button).
		fireEvent.pointerEnter( screen.getByRole( 'button', { name: 'A1' } ), { buttons: 1 } );
		expect( screen.getByRole( 'button', { name: 'A1' } ) ).toBeInTheDocument();
		expect( screen.getByText( '3 seats.' ) ).toBeInTheDocument();
	} );

	it( 'the Select tool opens the seat inspector, and a typed name pins as an override', async () => {
		renderWithClient( <SeatMapsScreen id="1" /> );
		await screen.findByRole( 'button', { name: 'A1' } );

		fireEvent.pointerDown( screen.getByRole( 'button', { name: 'A2' } ) );
		expect( screen.getByText( 'Seat A2' ) ).toBeInTheDocument();

		fireEvent.change( screen.getByLabelText( 'Seat name' ), { target: { value: 'Throne' } } );
		expect( screen.getByRole( 'button', { name: 'Throne' } ) ).toBeInTheDocument();

		// Clearing the field hands the seat back to the auto rule.
		fireEvent.change( screen.getByLabelText( 'Seat name' ), { target: { value: '' } } );
		expect( screen.getByRole( 'button', { name: 'A2' } ) ).toBeInTheDocument();
	} );

	it( 'saves the whole layout and re-seeds the editor from the answer', async () => {
		const saved = {
			...seatMapsWireResponse().seat_maps[ 0 ],
			name: 'Main Hall renamed',
		};
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( '/admin/settings' === path ) {
				return Promise.resolve( { currency: 'EUR' } );
			}
			if ( '/admin/seat-maps' === path && undefined === init ) {
				return Promise.resolve( seatMapsWireResponse() );
			}
			if ( '/admin/seat-maps/1' === path && 'PUT' === init?.method ) {
				return Promise.resolve( saved );
			}
			return Promise.resolve( seatMapsWireResponse() );
		} );

		renderWithClient( <SeatMapsScreen id="1" /> );
		await screen.findByRole( 'button', { name: 'A1' } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save seat map' } ) );

		// The editor re-seeds from the answer - the name FIELD carries the server's word (the
		// heading keeps the list row's name until the invalidation refetch lands, as everywhere).
		await waitFor( () => expect( screen.getByLabelText( 'Name' ) ).toHaveValue( 'Main Hall renamed' ) );

		const put = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'PUT' === ( init as RequestInit | undefined )?.method );
		expect( put ).toBeDefined();
		const body = JSON.parse( String( ( put?.[ 1 ] as RequestInit ).body ) );
		expect( body.grid ).toEqual( { rows: 2, cols: 3 } );
		expect( body.zones ).toEqual( [ { name: 'VIP', palette_slot: 2, kind: 'percent', amount: 20 } ] );
		expect( body.seats ).toEqual( [
			{ row: 0, col: 0, zone: 0 },
			{ row: 0, col: 2 },
			{ row: 1, col: 0 },
			{ row: 1, col: 2, name: 'Box 1' },
		] );
	} );

	it( 'a 400 surfaces the layout sentence on the page', async () => {
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( '/admin/settings' === path ) {
				return Promise.resolve( { currency: 'EUR' } );
			}
			if ( undefined !== init?.method ) {
				return Promise.reject( new ApiError( 'reservant_invalid', 'invalid_request', 400, 'Seat names must be unique - "Box 1" appears twice.' ) );
			}
			return Promise.resolve( seatMapsWireResponse() );
		} );

		renderWithClient( <SeatMapsScreen id="1" /> );
		await screen.findByRole( 'button', { name: 'A1' } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save seat map' } ) );

		expect( await screen.findByText( 'Seat names must be unique - "Box 1" appears twice.' ) ).toBeInTheDocument();
	} );

	it( 'a 409 referenced save locks the map on the page, and the list wears the lock', async () => {
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( '/admin/settings' === path ) {
				return Promise.resolve( { currency: 'EUR' } );
			}
			if ( undefined !== init?.method ) {
				return Promise.reject( new ApiError( 'reservant_conflict', 'referenced', 409, 'This seat map is in use.' ) );
			}
			return Promise.resolve( seatMapsWireResponse() );
		} );

		const { unmount } = renderWithClient( <SeatMapsScreen id="1" /> );
		await screen.findByRole( 'button', { name: 'A1' } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save seat map' } ) );

		expect( await screen.findByText( 'Locked (in use)' ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Save seat map' } ) ).toBeDisabled();
		// Locked renders the room read-only: the seats are spans now, not buttons.
		expect( screen.queryByRole( 'button', { name: 'A1' } ) ).not.toBeInTheDocument();
		expect( screen.getByText( 'A1' ) ).toBeInTheDocument();

		unmount();
		renderWithClient( <SeatMapsScreen /> );
		const mainHall = await screen.findByRole( 'button', { name: 'Main Hall' } );
		expect( within( mainHall.closest( 'tr' ) as HTMLElement ).getByText( 'Locked (in use)' ) ).toBeInTheDocument();
	} );
} );

describe( 'SeatMapsScreen - a new map', () => {
	it( 'opens blank with the seat brush armed, fills from the seed helper, and posts the layout', async () => {
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( '/admin/settings' === path ) {
				return Promise.resolve( { currency: 'EUR' } );
			}
			if ( '/admin/seat-maps' === path && 'POST' === init?.method ) {
				return Promise.resolve( {
					id: 9,
					name: 'Studio',
					grid: { rows: 2, cols: 3 },
					zones: [],
					seats: [],
				} );
			}
			return Promise.resolve( seatMapsWireResponse() );
		} );

		renderWithClient( <SeatMapsScreen id="new" /> );

		await screen.findByRole( 'heading', { name: 'New seat map', level: 2 } );
		fireEvent.change( screen.getByLabelText( 'Name' ), { target: { value: 'Studio' } } );
		fireEvent.change( screen.getByLabelText( 'Rows to fill' ), { target: { value: '2' } } );
		fireEvent.change( screen.getByLabelText( 'Seats per row' ), { target: { value: '2' } } );
		fireEvent.change( screen.getByLabelText( 'Gaps after seats' ), { target: { value: '1' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Fill rows' } ) );

		// 2 rows x 2 seats around a gap column: A1 _ A2 / B1 _ B2.
		expect( screen.getByText( '4 seats.' ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'B2' } ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Save seat map' } ) );
		await waitFor( () => expect( window.location.hash ).toBe( '#/9' ) );

		const post = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'POST' === ( init as RequestInit | undefined )?.method );
		const body = JSON.parse( String( ( post?.[ 1 ] as RequestInit ).body ) );
		expect( body.name ).toBe( 'Studio' );
		expect( body.grid ).toEqual( { rows: 2, cols: 3 } );
		expect( body.seats ).toEqual( [
			{ row: 0, col: 0 },
			{ row: 0, col: 2 },
			{ row: 1, col: 0 },
			{ row: 1, col: 2 },
		] );
	} );

	it( 'refuses to save an empty room', async () => {
		renderWithClient( <SeatMapsScreen id="new" /> );
		await screen.findByRole( 'heading', { name: 'New seat map', level: 2 } );
		fireEvent.change( screen.getByLabelText( 'Name' ), { target: { value: 'Studio' } } );
		expect( screen.getByRole( 'button', { name: 'Save seat map' } ) ).toBeDisabled();
	} );
} );

describe( 'SeatMapsScreen - zones editing', () => {
	it( 'adds a zone, paints it, and deleting the zone returns its seats to base', async () => {
		renderWithClient( <SeatMapsScreen id="2" /> );
		await screen.findByRole( 'button', { name: 'A1' } );

		fireEvent.click( screen.getByRole( 'button', { name: 'Add zone' } ) );
		expect( screen.getByLabelText( 'Zone name' ) ).toHaveValue( 'Zone 1' );

		// The new zone becomes a painting tool; painting a seat wears its slot class.
		fireEvent.click( screen.getByRole( 'button', { name: 'Zone 1' } ) );
		fireEvent.pointerDown( screen.getByRole( 'button', { name: 'A1' } ) );
		expect( screen.getByRole( 'button', { name: 'A1' } ) ).toHaveClass( 'rv-seat--zone-0' );

		fireEvent.click( screen.getByRole( 'button', { name: 'Delete zone' } ) );
		expect( screen.getByRole( 'button', { name: 'A1' } ) ).not.toHaveClass( 'rv-seat--zone-0' );
	} );
} );
