/**
 * The calendar's label-contrast guarantee, measured rather than eyeballed.
 *
 * Every event label renders in the theme's own `--rv-text` over a fill built from a staff hue:
 * an `EVENT_TINT_PERCENT` tint for a booking, that tint plus a banner gradient for an occurrence,
 * a hatch stripe for a gap. All of those composites are pure arithmetic over hex colours, so WCAG
 * contrast is computable here - and computing it is the point: with eight hues and two themes
 * there are too many pairings for anyone to eyeball, and the last flat-fill design shipped a
 * pairing that measured 1.05:1 in dark mode before it was caught.
 *
 * Every input is read from the code that paints it, never copied: the tint and the two gradient
 * alphas come from `ReservantCalendar.tsx`'s own exports, and the theme hexes and time-line
 * opacity are parsed OUT OF THE STYLESHEETS at test time (`$themes` in `_settings.scss`,
 * `.rv-cal-event__time` in `_calendar.scss`). Hand-copied values were rejected deliberately: a
 * copy is only checked by whoever remembers to update it, and a drifted copy passing green while
 * the real screen sinks below AA is exactly the failure mode this suite exists to rule out. The
 * parsers throw loudly on any shape they do not recognise - if `$themes` is restructured, this
 * file fails and says so rather than measuring against nothing.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_PALETTE } from '../colors';
import {
	EVENT_TINT_PERCENT,
	GAP_HATCH_ALPHA_HEX,
	NEUTRAL_COLOR,
	OCCURRENCE_BANNER_ALPHA_HEX,
} from '../ReservantCalendar';

const STYLE_DIR = join( __dirname, '..', '..', 'style' );
const settingsScss = readFileSync( join( STYLE_DIR, '_settings.scss' ), 'utf8' );
const calendarScss = readFileSync( join( STYLE_DIR, '_calendar.scss' ), 'utf8' );

type ThemeName = 'light' | 'dark';

/**
 * One theme's map body out of `$themes`. Slicing from this theme's opener to the other's (or the
 * file end) is enough precision, because only line-anchored keys are read out of the slice.
 */
function themeSlice( name: ThemeName ): string {
	const light = settingsScss.indexOf( 'light: (' );
	const dark = settingsScss.indexOf( 'dark: (' );
	if ( -1 === light || -1 === dark || dark < light ) {
		throw new Error( 'contrast.test: could not find the light/dark blocks of $themes in _settings.scss - the map changed shape, update this parser.' );
	}
	return 'light' === name ? settingsScss.slice( light, dark ) : settingsScss.slice( dark );
}

/**
 * A single hex value out of a theme block. Anchored to the line start so `surface:` can never
 * match `surface-sunk:` and `text:` can never match `rail-text:`.
 */
function themeHex( name: ThemeName, key: 'surface' | 'text' ): string {
	const match = new RegExp( `^\\s*${ key }:\\s*(#[0-9a-fA-F]{6})`, 'm' ).exec( themeSlice( name ) );
	if ( null === match || undefined === match[ 1 ] ) {
		throw new Error( `contrast.test: could not parse "${ key }" out of the ${ name } theme in _settings.scss - update this parser alongside the map.` );
	}
	return match[ 1 ];
}

/**
 * The `.rv-cal-event__time` opacity `_calendar.scss` actually ships. The rule body contains Sass
 * interpolations (`#{s.$font-mono}`) whose braces would end a naive `[^{}]` body match early, so
 * interpolations are stripped first; the first balanced `{...}` after the selector is then
 * exactly the rule body.
 */
function timeOpacity(): number {
	const start = calendarScss.indexOf( '.rv-cal-event__time' );
	if ( -1 === start ) {
		throw new Error( 'contrast.test: could not find the .rv-cal-event__time rule in _calendar.scss - update this parser alongside the rule.' );
	}
	const body = /\{([^{}]*)\}/.exec( calendarScss.slice( start ).replace( /#\{[^}]*\}/g, '' ) );
	const match = /opacity:\s*([\d.]+)/.exec( body?.[ 1 ] ?? '' );
	if ( null === match || undefined === match[ 1 ] ) {
		throw new Error( 'contrast.test: could not parse the .rv-cal-event__time opacity out of _calendar.scss - update this parser alongside the rule.' );
	}
	const value = Number( match[ 1 ] );
	if ( ! ( value > 0 && value <= 1 ) ) {
		throw new Error( `contrast.test: parsed a nonsensical time opacity (${ match[ 1 ] }) out of _calendar.scss.` );
	}
	return value;
}

const THEMES = {
	light: { surface: themeHex( 'light', 'surface' ), text: themeHex( 'light', 'text' ) },
	dark: { surface: themeHex( 'dark', 'surface' ), text: themeHex( 'dark', 'text' ) },
} as const;

const TIME_OPACITY = timeOpacity();
const TINT = EVENT_TINT_PERCENT / 100;
const BANNER_ALPHA = parseInt( OCCURRENCE_BANNER_ALPHA_HEX, 16 ) / 255;
const HATCH_ALPHA = parseInt( GAP_HATCH_ALPHA_HEX, 16 ) / 255;

type Rgb = [ number, number, number ];

function rgb( hex: string ): Rgb {
	return [ 1, 3, 5 ].map( ( i ) => parseInt( hex.slice( i, i + 2 ), 16 ) ) as Rgb;
}

/** `fg` composited over `bg` at `alpha` - what the eye actually receives from a translucent layer. */
function over( fg: Rgb, bg: Rgb, alpha: number ): Rgb {
	return fg.map( ( channel, i ) => channel * alpha + ( bg[ i ] ?? 0 ) * ( 1 - alpha ) ) as Rgb;
}

function luminance( [ r, g, b ]: Rgb ): number {
	const lin = ( channel: number ): number => {
		const s = channel / 255;
		return s <= 0.03928 ? s / 12.92 : Math.pow( ( s + 0.055 ) / 1.055, 2.4 );
	};
	return 0.2126 * lin( r ) + 0.7152 * lin( g ) + 0.0722 * lin( b );
}

function contrast( a: Rgb, b: Rgb ): number {
	const [ hi, lo ] = [ luminance( a ), luminance( b ) ].sort( ( x, y ) => y - x );
	return ( ( hi ?? 0 ) + 0.05 ) / ( ( lo ?? 0 ) + 0.05 );
}

const AA = 4.5;

describe( 'the stylesheet parse itself', () => {
	// The module throws on an unparseable file, so reaching here means the parse ran; this pins
	// what it produced to the shapes the arithmetic below assumes, and documents in one place what
	// "the live values" were at last edit (light #ffffff/#101619, dark #141b1d/#e6eded, .85).
	it( 'produced four hex colours and a sane opacity', () => {
		for ( const theme of Object.values( THEMES ) ) {
			expect( theme.surface ).toMatch( /^#[0-9a-fA-F]{6}$/ );
			expect( theme.text ).toMatch( /^#[0-9a-fA-F]{6}$/ );
		}
		expect( TIME_OPACITY ).toBeGreaterThan( 0 );
		expect( TIME_OPACITY ).toBeLessThanOrEqual( 1 );
	} );
} );

describe.each( Object.entries( THEMES ) )( 'event label contrast, %s theme', ( _name, theme ) => {
	const surface = rgb( theme.surface );
	const text = rgb( theme.text );

	it.each( DEFAULT_PALETTE )( 'title clears AA on the %s booking tint', ( hue ) => {
		const fill = over( rgb( hue ), surface, TINT );
		expect( contrast( text, fill ) ).toBeGreaterThanOrEqual( AA );
	} );

	it.each( DEFAULT_PALETTE )( 'the faded time line clears AA on the %s booking tint', ( hue ) => {
		const fill = over( rgb( hue ), surface, TINT );
		const ink = over( text, fill, TIME_OPACITY );
		expect( contrast( ink, fill ) ).toBeGreaterThanOrEqual( AA );
	} );

	it.each( DEFAULT_PALETTE )( 'the gap label clears AA on the densest %s hatch stripe', ( hue ) => {
		// The hatch has no fill of its own; the stripe over the bare surface is its darkest point,
		// and this is exactly the pairing the `var(--rv-text)` gap label ruling exists for.
		const stripe = over( rgb( hue ), surface, HATCH_ALPHA );
		expect( contrast( text, stripe ) ).toBeGreaterThanOrEqual( AA );
	} );

	it( 'the occurrence title clears AA at the banner gradient\'s darkest point', () => {
		// Gradient top stop composited over the tinted fill: hue at BANNER_ALPHA over hue at TINT
		// collapses to one hue application at the combined fraction.
		const combined = BANNER_ALPHA + TINT * ( 1 - BANNER_ALPHA );
		const top = over( rgb( NEUTRAL_COLOR ), surface, combined );
		expect( contrast( text, top ) ).toBeGreaterThanOrEqual( AA );
	} );
} );
