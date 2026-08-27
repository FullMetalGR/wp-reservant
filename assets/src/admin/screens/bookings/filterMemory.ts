/**
 * Per-screen filter memory, in `sessionStorage` (the catalog's active tab is kept the same way):
 * filters survive a reload, die with the tab, and never touch the URL. Not the hash,
 * which `App.tsx` reserves for a detail id and nothing else; not the query string, where every
 * filter change would become a history entry and Back would stop meaning "the screen I came from".
 *
 * Both halves swallow storage failures. A browser that refuses `sessionStorage` (private mode,
 * site-data blocks) costs the owner the memory, never the screen.
 */

export function readFilterMemory( key: string ): Record< string, unknown > | null {
	try {
		const raw = window.sessionStorage.getItem( key );
		if ( null === raw ) {
			return null;
		}
		const parsed: unknown = JSON.parse( raw );
		if ( 'object' !== typeof parsed || null === parsed || Array.isArray( parsed ) ) {
			return null;
		}
		return parsed as Record< string, unknown >;
	} catch {
		return null;
	}
}

export function writeFilterMemory( key: string, value: Record< string, unknown > ): void {
	try {
		window.sessionStorage.setItem( key, JSON.stringify( value ) );
	} catch {
		// Nothing to do: the filters still work, they just will not survive a reload.
	}
}
