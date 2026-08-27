import { format } from 'date-fns';
import { convertPhpFormat } from '../wpDateFormat';

// Every expectation here is a ROUND TRIP: the converted pattern is pushed through date-fns
// `format()` against a known date, because asserting the pattern string alone would happily pass
// for a pattern that throws at render time - and a picker that crashes because an owner typed an
// odd format into Settings > General is the exact failure this module exists to prevent. Pattern
// strings are additionally pinned only where the SHAPE of the output is itself the contract (the
// quoting/minimality traps). The fixture is host-timezone-safe the same way the whole admin is:
// a local-constructor Date reads back its own wall-clock digits through the local getters
// `format()` uses, on any machine - only the timezone-token tests see the host, and those assert
// shape, not value.

// Monday 2026-08-03 15:05:09 - a day/hour pair where padded and unpadded forms differ.
const monday = new Date( 2026, 7, 3, 15, 5, 9 );

describe( 'convertPhpFormat', () => {
	describe( 'the Settings > General presets', () => {
		// The date and time formats WordPress itself offers as radio choices, plus the combined
		// default used all over core. If any of these break, every stock site renders wrong.
		it.each( [
			[ 'F j, Y', 'MMMM d, yyyy', 'August 3, 2026' ],
			[ 'Y-m-d', 'yyyy-MM-dd', '2026-08-03' ],
			[ 'm/d/Y', 'MM/dd/yyyy', '08/03/2026' ],
			[ 'd/m/Y', 'dd/MM/yyyy', '03/08/2026' ],
			[ 'g:i a', 'h:mm aaa', '3:05 pm' ],
			[ 'g:i A', 'h:mm a', '3:05 PM' ],
			[ 'H:i', 'HH:mm', '15:05' ],
			[ 'F j, Y g:i a', 'MMMM d, yyyy h:mm aaa', 'August 3, 2026 3:05 pm' ],
		] )( '%s -> %s', ( php, pattern, rendered ) => {
			expect( convertPhpFormat( php ) ).toBe( pattern );
			expect( format( monday, pattern ) ).toBe( rendered );
		} );
	} );

	describe( 'single tokens', () => {
		it.each( [
			[ 'd', '03' ],
			[ 'j', '3' ],
			[ 'D', 'Mon' ],
			[ 'l', 'Monday' ],
			[ 'N', '1' ], // ISO Monday
			[ 'm', '08' ],
			[ 'n', '8' ],
			[ 'M', 'Aug' ],
			[ 'F', 'August' ],
			[ 'Y', '2026' ],
			[ 'y', '26' ],
			[ 'o', '2026' ],
			[ 'x', '2026' ],
			[ 'X', '2026' ], // approximation: PHP prints "+2026"; uuuu drops the sign
			[ 'g', '3' ],
			[ 'G', '15' ],
			[ 'h', '03' ],
			[ 'H', '15' ],
			[ 'i', '05' ],
			[ 's', '09' ],
			[ 'a', 'pm' ],
			[ 'A', 'PM' ],
			[ 'H:i:s', '15:05:09' ],
		] )( '%s renders %s', ( php, rendered ) => {
			expect( format( monday, convertPhpFormat( php ) ) ).toBe( rendered );
		} );

		it( 'maps W to the zero-padded ISO week PHP prints', () => {
			// 2026-01-05 is the Monday of ISO week 2; PHP date('W') answers "02", padded.
			expect( format( new Date( 2026, 0, 5 ), convertPhpFormat( 'W' ) ) ).toBe( '02' );
		} );

		it( 'renders the 12-hour tokens as 12, not 0, at midnight - the PHP reading', () => {
			const midnight = new Date( 2026, 7, 3, 0, 5, 9 );
			expect( format( midnight, convertPhpFormat( 'g' ) ) ).toBe( '12' );
			expect( format( midnight, convertPhpFormat( 'h' ) ) ).toBe( '12' );
			expect( format( midnight, convertPhpFormat( 'G' ) ) ).toBe( '0' );
			expect( format( midnight, convertPhpFormat( 'H' ) ) ).toBe( '00' );
		} );

		it( 'maps the subsecond tokens onto the fraction-of-second family', () => {
			const withMs = new Date( 2026, 7, 3, 15, 5, 9, 123 );
			// PHP u is microseconds; a JS Date bottoms out at ms, so the tail is zeros.
			expect( format( withMs, convertPhpFormat( 'u' ) ) ).toBe( '123000' );
			expect( format( withMs, convertPhpFormat( 'v' ) ) ).toBe( '123' );
		} );

		it( 'maps U to an epoch-seconds count', () => {
			// The value is the host's reading of the local-constructor fixture, so shape only.
			expect( format( monday, convertPhpFormat( 'U' ) ) ).toMatch( /^\d{10}$/ );
		} );
	} );

	describe( 'the ordinal suffix S', () => {
		it( 'fuses jS into the single do token', () => {
			expect( convertPhpFormat( 'jS' ) ).toBe( 'do' );
			expect( format( monday, convertPhpFormat( 'F jS, Y' ) ) ).toBe( 'August 3rd, 2026' );
		} );

		it( 'fuses dS too, giving up the zero-padding date-fns cannot keep', () => {
			// PHP prints "03rd"; there is no padded ordinal in LDML, and "3rd" beats "03".
			expect( format( monday, convertPhpFormat( 'dS' ) ) ).toBe( '3rd' );
		} );

		it( 'drops an S that does not immediately follow a day-of-month token', () => {
			// PHP prints a floating "rd" here; date-fns has no standalone-suffix token at all.
			expect( format( monday, convertPhpFormat( 'j S' ) ) ).toBe( '3 ' );
			expect( format( monday, convertPhpFormat( 'FS' ) ) ).toBe( 'August' );
		} );
	} );

	describe( 'backslash escaping (PHP) -> quoting (date-fns)', () => {
		it( 'turns escaped literals into one minimal quoted run', () => {
			// One region, not one per character: 'a''t' would render "a't", not "at".
			expect( convertPhpFormat( '\\a\\t' ) ).toBe( "'at'" );
			expect( format( monday, "'at'" ) ).toBe( 'at' );
			expect( format( monday, convertPhpFormat( '\\a\\t g:i a' ) ) ).toBe( 'at 3:05 pm' );
		} );

		it( 'keeps a literal backslash (double backslash in PHP)', () => {
			expect( format( monday, convertPhpFormat( 'j\\\\j' ) ) ).toBe( '3\\3' );
		} );

		it( 'prints a trailing lone backslash as itself, as PHP does', () => {
			expect( format( monday, convertPhpFormat( 'j\\' ) ) ).toBe( '3\\' );
		} );

		it( 'treats an escaped token character as the literal it is in PHP', () => {
			// \j must print "j", never the day number - and never throw as a bare letter would.
			expect( format( monday, convertPhpFormat( '\\j j' ) ) ).toBe( 'j 3' );
		} );
	} );

	describe( 'apostrophes in the input', () => {
		it( 'survives a literal apostrophe by doubling it inside the quoted run', () => {
			// PHP: l is Monday, ' is a plain literal, \s is an escaped literal s.
			expect( format( monday, convertPhpFormat( "l'\\s j" ) ) ).toBe( "Monday's 3" );
		} );

		it( 'renders a lone apostrophe format', () => {
			expect( convertPhpFormat( "'" ) ).toBe( "''" );
			expect( format( monday, "''" ) ).toBe( "'" );
		} );

		it( 'survives an apostrophe inside an escaped word', () => {
			expect( format( monday, convertPhpFormat( "\\o'\\c\\l\\o\\c\\k" ) ) ).toBe( "o'clock" );
		} );
	} );

	describe( 'characters PHP treats as literals but date-fns treats as tokens', () => {
		// The whole non-token PHP alphabet, verified against PHP 8.4. Bare, several of these ARE
		// date-fns tokens (b renders "PM", k an hour, R a year) and the REST throw as unescaped
		// Latin letters - either way an unquoted pass-through is wrong, so all must come out
		// quoted and render as themselves.
		it.each( [ 'b', 'C', 'E', 'f', 'J', 'k', 'K', 'q', 'Q', 'R', 'V' ] )(
			'renders a bare %s as the literal PHP prints',
			( ch ) => {
				expect( convertPhpFormat( ch ) ).toBe( "'" + ch + "'" );
				expect( format( monday, convertPhpFormat( ch ) ) ).toBe( ch );
			}
		);

		it( 'renders non-letter unknowns bare - no quote noise around punctuation', () => {
			expect( convertPhpFormat( 'Y-m-d' ) ).toBe( 'yyyy-MM-dd' );
			expect( format( monday, convertPhpFormat( 'j.n.Y' ) ) ).toBe( '3.8.2026' );
		} );
	} );

	describe( 'tokens date-fns cannot express', () => {
		it.each( [ 'w', 'z', 't', 'L', 'B', 'I', 'Z' ] )( 'drops %s rather than lie', ( ch ) => {
			// Alone they leave nothing, and the empty pattern is itself a throw in date-fns -
			// hence the single-space fallback.
			expect( convertPhpFormat( ch ) ).toBe( ' ' );
			expect( format( monday, convertPhpFormat( ch ) ) ).toBe( ' ' );
		} );

		it( 'drops them in context without disturbing the rest', () => {
			expect( format( monday, convertPhpFormat( 'Y-z' ) ) ).toBe( '2026-' );
		} );

		it( 'never returns the empty pattern, which format() throws on', () => {
			expect( () => format( monday, '' ) ).toThrow();
			expect( convertPhpFormat( '' ) ).toBe( ' ' );
			expect( format( monday, convertPhpFormat( '' ) ) ).toBe( ' ' );
		} );
	} );

	describe( 'timezone tokens', () => {
		// The rendered offset is the HOST's at the fixture instant, so these assert shape. What
		// matters is the mapping and that none of them throw.
		it.each( [
			[ 'O', 'xx', /^[+-]\d{4}$/ ],
			[ 'P', 'xxx', /^[+-]\d{2}:\d{2}$/ ],
			[ 'p', 'XXX', /^(Z|[+-]\d{2}:\d{2})$/ ], // PHP 8's p: as P, but Z for UTC
			[ 'T', 'zzz', /^GMT/ ], // abbreviation degrades to a GMT offset
			[ 'e', 'zzzz', /^GMT/ ], // IANA name degrades to a GMT offset
		] )( '%s -> %s', ( php, pattern, shape ) => {
			expect( convertPhpFormat( php ) ).toBe( pattern );
			expect( format( monday, pattern ) ).toMatch( shape );
		} );
	} );

	describe( 'whole-datetime tokens', () => {
		it( 'expands c to ISO 8601 with the T quoted', () => {
			expect( convertPhpFormat( 'c' ) ).toBe( "yyyy-MM-dd'T'HH:mm:ssxxx" );
			expect( format( monday, convertPhpFormat( 'c' ) ) ).toMatch(
				/^2026-08-03T15:05:09[+-]\d{2}:\d{2}$/
			);
		} );

		it( 'expands r to RFC 2822', () => {
			expect( format( monday, convertPhpFormat( 'r' ) ) ).toMatch(
				/^Mon, 03 Aug 2026 15:05:09 [+-]\d{4}$/
			);
		} );
	} );

	describe( 'the no-throw guarantee', () => {
		it( 'holds for every printable ASCII character, bare and escaped', () => {
			for ( let code = 32; code <= 126; code++ ) {
				const ch = String.fromCharCode( code );
				expect( () => format( monday, convertPhpFormat( ch ) ) ).not.toThrow();
				expect( () => format( monday, convertPhpFormat( '\\' + ch ) ) ).not.toThrow();
			}
		} );

		it( 'holds for every adjacent pair of ASCII letters and quote characters', () => {
			// Adjacent tokens can merge into longer runs of one letter (jd -> ddd); merged runs
			// may render oddly but every one is still a valid date-fns token, so none may throw.
			const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ\'\\';
			for ( const first of alphabet ) {
				for ( const second of alphabet ) {
					const php = first + second;
					expect( () => format( monday, convertPhpFormat( php ) ) ).not.toThrow();
				}
			}
		} );
	} );
} );
