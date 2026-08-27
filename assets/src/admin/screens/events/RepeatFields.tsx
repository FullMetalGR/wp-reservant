import { __ } from '@wordpress/i18n';
import { CheckboxControl, DateField, SegmentedControl, SelectControl, TextControl } from '../../components/ui';
import type { EndMode, RepeatRule, RepeatUnit } from './occurrenceRule';

/**
 * The controls that describe a repeat, and nothing else - `DatesPanel` owns the rule, the
 * dates it generates, and what happens to them. Splitting it out keeps the composer readable while
 * the four units each grow their own extra field.
 *
 * `weekStartsOn` is the site's `start_of_week`, passed in the way `generateDates` and the
 * calendar's `navigation.tsx` both take it. Here it only decides the ORDER the weekday boxes are
 * drawn in, so the row reads the way the owner's own calendar does; the rule's meaning is the
 * generator's business.
 */

interface RepeatFieldsProps {
	rule: RepeatRule;
	onPatch: ( patch: Partial< RepeatRule > ) => void;
	weekStartsOn: number;
}

/** Indexed the way `Date.getUTCDay()` counts, so 0 is Sunday whatever the site's week start is. */
function weekdayNames(): string[] {
	return [
		__( 'Sunday', 'reservant' ),
		__( 'Monday', 'reservant' ),
		__( 'Tuesday', 'reservant' ),
		__( 'Wednesday', 'reservant' ),
		__( 'Thursday', 'reservant' ),
		__( 'Friday', 'reservant' ),
		__( 'Saturday', 'reservant' ),
	];
}

function unitOptions(): { label: string; value: RepeatUnit }[] {
	return [
		{ label: __( 'On chosen weekdays', 'reservant' ), value: 'weeks' },
		{ label: __( 'Every so many days', 'reservant' ), value: 'days' },
		{ label: __( 'Monthly, on the same date', 'reservant' ), value: 'monthsByDate' },
		{ label: __( 'Monthly, on a weekday', 'reservant' ), value: 'monthsByWeekday' },
	];
}

/**
 * One label per unit rather than a number box captioned by a separate word: a sentence must
 * not be built out of translated fragments, and "Repeat every" + "weeks" is exactly that.
 * Each unit gets its own whole string instead.
 */
function intervalLabel( unit: RepeatUnit ): string {
	if ( 'days' === unit ) {
		return __( 'Repeat every (days)', 'reservant' );
	}
	if ( 'weeks' === unit ) {
		return __( 'Repeat every (weeks)', 'reservant' );
	}
	return __( 'Repeat every (months)', 'reservant' );
}

function nthOptions(): { label: string; value: string }[] {
	return [
		{ label: __( 'First', 'reservant' ), value: '1' },
		{ label: __( 'Second', 'reservant' ), value: '2' },
		{ label: __( 'Third', 'reservant' ), value: '3' },
		{ label: __( 'Fourth', 'reservant' ), value: '4' },
		{ label: __( 'Fifth', 'reservant' ), value: '5' },
		{ label: __( 'Last', 'reservant' ), value: '-1' },
	];
}

export function RepeatFields( { rule, onPatch, weekStartsOn }: RepeatFieldsProps ) {
	const names = weekdayNames();
	// The site's own week order, so a Monday-start site never sees Sunday first.
	const order = Array.from( { length: 7 }, ( _unused, index ) => ( weekStartsOn + index ) % 7 );

	function toggleWeekday( day: number, checked: boolean ): void {
		const next = checked ? [ ...rule.weekdays, day ] : rule.weekdays.filter( ( each ) => each !== day );
		onPatch( { weekdays: next } );
	}

	return (
		<>
			<SelectControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Repeats', 'reservant' ) }
				value={ rule.unit }
				options={ unitOptions() }
				onChange={ ( value ) => onPatch( { unit: value as RepeatUnit } ) }
			/>

			{ 'weeks' === rule.unit && (
				<div className="rv-daypicks">
					{ order.map( ( day ) => (
						<CheckboxControl
							key={ day }
							label={ names[ day ] ?? '' }
							checked={ rule.weekdays.includes( day ) }
							onChange={ ( checked ) => toggleWeekday( day, checked ) }
						/>
					) ) }
				</div>
			) }
			{ 'weeks' === rule.unit && 0 === rule.weekdays.length && (
				<p className="rv-faint">
					{ __( 'With none ticked, the run repeats on the weekday its first date falls on.', 'reservant' ) }
				</p>
			) }

			{ 'monthsByWeekday' === rule.unit && (
				<div className="rv-grid">
					<SelectControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Which one', 'reservant' ) }
						value={ String( rule.nth ) }
						options={ nthOptions() }
						onChange={ ( value ) => onPatch( { nth: parseInt( value, 10 ) } ) }
					/>
					<SelectControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Weekday', 'reservant' ) }
						value={ String( rule.nthWeekday ) }
						options={ order.map( ( day ) => ( { label: names[ day ] ?? '', value: String( day ) } ) ) }
						onChange={ ( value ) => onPatch( { nthWeekday: parseInt( value, 10 ) } ) }
					/>
				</div>
			) }
			{ 'monthsByWeekday' === rule.unit && (
				<p className="rv-faint">
					{ __( 'Months without that day are skipped - not every month has a fifth Monday.', 'reservant' ) }
				</p>
			) }
			{ 'monthsByDate' === rule.unit && (
				<p className="rv-faint">
					{ __( 'Months too short for that date are skipped - a run on the 31st has no February date.', 'reservant' ) }
				</p>
			) }

			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				min={ 1 }
				label={ intervalLabel( rule.unit ) }
				value={ String( rule.interval ) }
				onChange={ ( value ) => onPatch( { interval: parseInt( value, 10 ) || 1 } ) }
			/>

			<SegmentedControl< EndMode >
				label={ __( 'Runs until', 'reservant' ) }
				value={ rule.endMode }
				options={ [
					{ label: __( 'A date', 'reservant' ), value: 'until' },
					{ label: __( 'A number of dates', 'reservant' ), value: 'count' },
				] }
				onChange={ ( value ) => onPatch( { endMode: value } ) }
			/>

			{ 'until' === rule.endMode ? (
				<DateField
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					label={ __( 'Last date to consider', 'reservant' ) }
					help={ __( 'Inclusive: a date landing exactly here is still added.', 'reservant' ) }
					value={ rule.until }
					onChange={ ( value ) => onPatch( { until: value } ) }
				/>
			) : (
				<TextControl
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					type="number"
					min={ 1 }
					label={ __( 'How many dates', 'reservant' ) }
					value={ String( rule.count ) }
					onChange={ ( value ) => onPatch( { count: parseInt( value, 10 ) || 1 } ) }
				/>
			) }
		</>
	);
}
