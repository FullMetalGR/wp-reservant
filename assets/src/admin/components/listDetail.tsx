/**
 * The list-detail scaffold every catalog screen rides (`App.parseHash`'s detail-only hash
 * convention): a list query, a `#/{id}` resolved against it, and the four states in between.
 * Each catalog used to hand-copy the whole ladder - loading, error, find, not-found, empty -
 * and the copies shared a bug: the empty panel rendered WHILE the list was still loading, so a
 * mid-load snapshot read "No services yet" beside the spinner. The gate lives here now, once,
 * with the settledness rule built in.
 */
import { __ } from '@wordpress/i18n';
import { Button, Notice, Spinner } from './ui';

/** The slice of a TanStack list query this scaffold reads - structural, so any row type fits. */
export interface ListQueryState< T > {
	isLoading: boolean;
	isError: boolean;
	data: T[] | undefined;
}

export type ListDetailState< T > =
	| { kind: 'loading' }
	| { kind: 'error' }
	| { kind: 'notFound' }
	| { kind: 'found'; row: T };

/**
 * A detail hash's id resolved against the list query: the row when the list has answered and
 * holds it, otherwise which of the three waiting states the page should render. Ids are the
 * row's own numeric `id` - `#/new`-style create hashes branch before this is consulted.
 */
export function resolveListDetail< T extends { id: number } >(
	query: ListQueryState< T >,
	id: string
): ListDetailState< T > {
	if ( query.isLoading ) {
		return { kind: 'loading' };
	}
	if ( query.isError ) {
		return { kind: 'error' };
	}
	const row = ( query.data ?? [] ).find( ( entry ) => entry.id === Number( id ) );
	return undefined === row ? { kind: 'notFound' } : { kind: 'found', row };
}

/**
 * The three non-found states, rendered the one house way: a spinner, the list's own error
 * sentence, or the not-found notice with the way back to the list.
 */
export function DetailStates( {
	state,
	errorText,
	notFoundText,
}: {
	state: { kind: 'loading' | 'error' | 'notFound' };
	errorText: string;
	notFoundText: string;
} ) {
	if ( 'loading' === state.kind ) {
		return <Spinner />;
	}
	if ( 'error' === state.kind ) {
		return (
			<Notice status="error" isDismissible={ false }>
				{ errorText }
			</Notice>
		);
	}
	return (
		<div className="rv-stack">
			<div>
				<Button variant="link" onClick={ () => ( window.location.hash = '' ) }>
					{ __( 'Back to the list', 'reservant' ) }
				</Button>
			</div>
			<Notice status="warning" isDismissible={ false }>
				{ notFoundText }
			</Notice>
		</div>
	);
}

/** The list screen's status region: the query's failure as a sentence, its loading as a spinner. */
export function ListStatus( { query, errorText }: { query: ListQueryState< unknown >; errorText: string } ) {
	return (
		<>
			{ query.isError && (
				<Notice status="error" isDismissible={ false }>
					{ errorText }
				</Notice>
			) }
			{ query.isLoading && <Spinner /> }
		</>
	);
}

/**
 * The empty-state gate with the race fixed by construction: the empty panel renders only once
 * the list query has SETTLED empty - never beside `ListStatus`'s spinner (where it used to read
 * as an answer nobody had given yet), and never under its error notice (which already says what
 * is wrong). A list with rows renders its content regardless.
 */
export function ListContent( {
	query,
	count,
	emptyTitle,
	emptyBody,
	children,
}: {
	query: ListQueryState< unknown >;
	/** How many rows the content below would show - the visible count, filters applied. */
	count: number;
	emptyTitle: string;
	emptyBody: string;
	children: React.ReactNode;
} ) {
	if ( count > 0 ) {
		return <>{ children }</>;
	}
	if ( query.isLoading || query.isError ) {
		return null;
	}
	return (
		<div className="rv-panel rv-empty">
			<p className="rv-empty__title">{ emptyTitle }</p>
			<p>{ emptyBody }</p>
		</div>
	);
}
