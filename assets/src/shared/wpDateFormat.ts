/**
 * Converts a PHP `date()` format string - the alphabet WordPress stores in the `date_format` and
 * `time_format` options - into the Unicode LDML pattern date-fns `format()` speaks. The two
 * alphabets collide rather than merely differ: PHP `i` is minutes where date-fns `i` is ISO day
 * of week, PHP `M` is "Aug" where date-fns `M` is the month NUMBER, PHP escapes literals with a
 * backslash where date-fns quotes them - so an owner's format passed through unconverted renders
 * nonsense at best and throws at worst. date-fns refuses ANY unescaped Latin letter it does not
 * recognize (a `RangeError` at render time, i.e. a blanked screen for whatever typo the owner
 * saved in Settings > General), which is why every decision below is shaped so the returned
 * pattern can never throw, only degrade.
 */

/**
 * PHP token -> date-fns pattern, for every PHP token both sides can express. Three mappings are
 * traps a naive letter-for-letter table gets wrong:
 * - PHP `Y` (calendar year) must become `yyyy`, never `YYYY`: date-fns `YYYY` is the local
 *   WEEK-numbering year and throws without an opt-in flag, precisely because of this confusion.
 * - PHP `D` ("Mon") must become `EEE`: date-fns `D` is the day of the YEAR and also throws.
 * - PHP `a`/`A` are lowercase/UPPERCASE am-pm; date-fns widths run the other way (`a` = "PM",
 *   `aaa` = "pm").
 * Four mappings are approximations, each losing detail date-fns cannot express: `X` (signed year,
 * "+2026") and `x` land on `uuuu` and lose the plus sign; `e` ("Europe/Athens") and `T` ("EEST")
 * land on the GMT-offset forms `zzzz`/`zzz`, date-fns having no IANA-name or abbreviation token.
 * A year or a timezone marker rendered approximately beats one silently missing from the date.
 */
const TOKEN_MAP: Record< string, string > = {
	// Day
	d: 'dd', // 01-31
	D: 'EEE', // Mon-Sun
	j: 'd', // 1-31
	l: 'EEEE', // Monday-Sunday
	N: 'i', // ISO day of week, 1 (Mon) - 7 (Sun)
	// Week
	W: 'II', // ISO week of year, zero-padded ("02") on both sides
	// Month
	F: 'MMMM', // January-December
	m: 'MM', // 01-12
	M: 'MMM', // Jan-Dec
	n: 'M', // 1-12
	// Year
	o: 'RRRR', // ISO week-numbering year, 4 digits
	x: 'uuuu', // expanded year (PHP 8.2+); identical for years 1000-9999
	X: 'uuuu', // as `x`, minus the always-on sign PHP prints
	Y: 'yyyy', // 2026 (never YYYY - see above)
	y: 'yy', // 26
	// Time
	a: 'aaa', // am / pm
	A: 'a', // AM / PM
	g: 'h', // 1-12
	G: 'H', // 0-23
	h: 'hh', // 01-12
	H: 'HH', // 00-23
	i: 'mm', // minutes 00-59
	s: 'ss', // seconds 00-59
	u: 'SSSSSS', // microseconds; a JS Date only carries ms, so the tail is zeros both sides
	v: 'SSS', // milliseconds
	// Timezone
	e: 'zzzz', // IANA name -> GMT offset (approximation, see above)
	O: 'xx', // +0300
	P: 'xxx', // +03:00
	p: 'XXX', // +03:00, Z when UTC - exactly PHP 8.0's `p`
	T: 'zzz', // abbreviation -> GMT offset (approximation, see above)
	// Full date/time
	c: "yyyy-MM-dd'T'HH:mm:ssxxx", // ISO 8601
	r: 'EEE, dd MMM yyyy HH:mm:ss xx', // RFC 2822
	U: 't', // seconds since epoch
};

/**
 * PHP tokens date-fns has no honest rendering for at all: `w` (day of week 0-6, Sunday-based -
 * date-fns' closest is 1-7 and week-start-dependent, an off-by-one that would misnumber every
 * day), `z` (day of year, ZERO-based where date-fns' guarded `D` is one-based), `t` (days in the
 * month), `L` (leap-year flag), `B` (Swatch Internet Time - and a trap: date-fns `B` is "in the
 * afternoon"), `I` (DST flag), `Z` (offset in seconds). These drop from the output: rendering a
 * wrong number is worse than rendering nothing, and quoting the letter itself would strand a bare
 * "w" in the middle of a date, which reads as a bug.
 */
const UNREPRESENTABLE = new Set( [ 'w', 'z', 't', 'L', 'B', 'I', 'Z' ] );

/**
 * Escapes one contiguous run of literal characters for date-fns. A run containing any ASCII
 * letter is wrapped in ONE quoted region - date-fns throws on any bare Latin letter it does not
 * know and silently formats the ones it does, so an unquoted literal "b" renders "PM". One region
 * per run, never one per character: `'a''t'` does NOT read as two adjacent regions but as a
 * single region containing an escaped quote, and renders "a't". Inside (or outside) a region a
 * literal apostrophe is `''`, which is why doubling happens before wrapping - `"o'clock"` becomes
 * `'o''clock'`. Runs with no letter stay bare (punctuation and digits cannot throw), keeping the
 * common output ("MMMM d, yyyy") free of quote noise.
 */
function quoteLiteral( run: string ): string {
	const doubled = run.replace( /'/g, "''" );
	if ( ! /[a-zA-Z]/.test( run ) ) {
		return doubled;
	}
	return "'" + doubled + "'";
}

/**
 * Converts a PHP `date()` format (the raw `date_format` / `time_format` option value) to a
 * date-fns pattern. Total: whatever an owner typed into Settings > General, the returned pattern
 * is safe to hand to `format()` - unmappable tokens degrade or drop, unknown characters come
 * through as the literals PHP would have printed, and every emitted literal letter is quoted.
 *
 * Escaping follows PHP: `\` makes the next character a literal whatever it is, `\\` is a literal
 * backslash, and a trailing lone `\` prints itself (verified against PHP 8.4, not assumed).
 *
 * PHP `S` (the ordinal suffix, "3rd"'s "rd") only exists fused in date-fns, so `jS`/`dS` become
 * the single token `do`; `dS` thereby loses its zero-padding ("3rd", not "03rd"), and an `S` that
 * does not immediately follow a day-of-month token drops, where PHP would print a floating "rd".
 *
 * Known corner with no LDML spelling: two ADJACENT PHP tokens whose patterns end and begin with
 * the same letter (`jd` -> "d" + "dd") merge into one longer token, because LDML has no token
 * separator. Such formats ("the day, twice, no separator") do not survive conversion faithfully -
 * they still cannot throw, which is the guarantee that matters.
 *
 * Never returns the empty pattern: date-fns `format( date, '' )` itself throws (a `TypeError` off
 * a failed regex match), so a format built entirely of unrepresentable tokens - or an empty
 * option value - answers a single space instead of handing the caller a live grenade.
 */
export function convertPhpFormat( phpFormat: string ): string {
	let out = '';
	let literal = '';
	// The PHP token consumed immediately before the current character - '' after a literal or an
	// escape, so the `S` fold below can only ever see a day token it is truly adjacent to.
	let lastToken = '';

	const flush = (): void => {
		if ( '' !== literal ) {
			out += quoteLiteral( literal );
			literal = '';
		}
	};

	for ( let i = 0; i < phpFormat.length; i++ ) {
		const ch = phpFormat.charAt( i );

		if ( '\\' === ch ) {
			i += 1;
			literal += i < phpFormat.length ? phpFormat.charAt( i ) : '\\';
			lastToken = '';
			continue;
		}

		if ( 'S' === ch ) {
			if ( 'j' === lastToken || 'd' === lastToken ) {
				// Rewrite the just-emitted day token to its fused ordinal form. Safe to slice:
				// `lastToken` guarantees the output still ends with exactly that emission.
				const emitted = 'j' === lastToken ? 'd' : 'dd';
				out = out.slice( 0, out.length - emitted.length ) + 'do';
			}
			lastToken = 'S';
			continue;
		}

		const mapped = TOKEN_MAP[ ch ];
		if ( undefined !== mapped ) {
			flush();
			out += mapped;
			lastToken = ch;
			continue;
		}

		if ( UNREPRESENTABLE.has( ch ) ) {
			lastToken = ch;
			continue;
		}

		// Not a PHP token at all: PHP prints it as-is, so the conversion does too (quoted at
		// flush time if it needs to be). Dropping would eat the owner's punctuation; passing a
		// letter bare would throw or, worse, format - a literal "b" must not render "PM".
		literal += ch;
		lastToken = '';
	}

	flush();
	return '' === out ? ' ' : out;
}
