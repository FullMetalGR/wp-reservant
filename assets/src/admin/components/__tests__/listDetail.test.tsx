import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { DetailStates, ListContent, resolveListDetail } from '../listDetail';

const ROWS = [ { id: 4, name: 'Main hall' } ];

function query( patch: Partial< { isLoading: boolean; isError: boolean; data: typeof ROWS | undefined } > = {} ) {
	return { isLoading: false, isError: false, data: ROWS, ...patch };
}

describe( 'resolveListDetail - a hash id against the list query', () => {
	it( 'walks loading, error, not-found and found in that precedence', () => {
		expect( resolveListDetail( query( { isLoading: true, data: undefined } ), '4' ) ).toEqual( { kind: 'loading' } );
		expect( resolveListDetail( query( { isError: true, data: undefined } ), '4' ) ).toEqual( { kind: 'error' } );
		expect( resolveListDetail( query(), '9' ) ).toEqual( { kind: 'notFound' } );
		expect( resolveListDetail( query(), '4' ) ).toEqual( { kind: 'found', row: ROWS[ 0 ] } );
	} );
} );

describe( 'DetailStates - the three waiting states, one rendering', () => {
	it( 'renders the not-found notice with the way back to the list', () => {
		render( <DetailStates state={ { kind: 'notFound' } } errorText="err" notFoundText="No such record." /> );
		expect( screen.getByText( 'No such record.' ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Back to the list' } ) ).toBeInTheDocument();
	} );

	it( 'renders the list error sentence on a failed query', () => {
		render( <DetailStates state={ { kind: 'error' } } errorText="Could not load." notFoundText="gone" /> );
		expect( screen.getByText( 'Could not load.' ) ).toBeInTheDocument();
	} );
} );

describe( 'ListContent - the empty panel only once the list has settled', () => {
	it( 'never shows the empty panel while the list is still loading', () => {
		render(
			<ListContent query={ query( { isLoading: true, data: undefined } ) } count={ 0 } emptyTitle="Nothing yet" emptyBody="Add one.">
				<p>rows</p>
			</ListContent>
		);
		expect( screen.queryByText( 'Nothing yet' ) ).not.toBeInTheDocument();
		expect( screen.queryByText( 'rows' ) ).not.toBeInTheDocument();
	} );

	it( 'never shows the empty panel under an error notice', () => {
		render(
			<ListContent query={ query( { isError: true, data: undefined } ) } count={ 0 } emptyTitle="Nothing yet" emptyBody="Add one.">
				<p>rows</p>
			</ListContent>
		);
		expect( screen.queryByText( 'Nothing yet' ) ).not.toBeInTheDocument();
	} );

	it( 'shows the empty panel once the list settles empty, and the content once rows exist', () => {
		const { rerender } = render(
			<ListContent query={ query( { data: [] } ) } count={ 0 } emptyTitle="Nothing yet" emptyBody="Add one.">
				<p>rows</p>
			</ListContent>
		);
		expect( screen.getByText( 'Nothing yet' ) ).toBeInTheDocument();

		rerender(
			<ListContent query={ query() } count={ 1 } emptyTitle="Nothing yet" emptyBody="Add one.">
				<p>rows</p>
			</ListContent>
		);
		expect( screen.getByText( 'rows' ) ).toBeInTheDocument();
		expect( screen.queryByText( 'Nothing yet' ) ).not.toBeInTheDocument();
	} );
} );
