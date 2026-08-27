import { __ } from '@wordpress/i18n';
import { Button, DateField } from '../../components/ui';

/**
 * The adder for a hand-picked run ("12 Sep, 18 Sep and 1 Oct"): one date field and one button that
 * files it into the list below. Deliberately not a multi-select calendar - the picked dates are
 * shown, counted, clash-flagged and removable as pending rows in `DatesList`, so a second way of
 * displaying the same list would be the one that goes stale.
 */

interface DateListFieldProps {
	value: string;
	onChange: ( value: string ) => void;
	onAdd: () => void;
	/** False while the field is empty or the date is already in the list. */
	canAdd: boolean;
}

export function DateListField( { value, onChange, onAdd, canAdd }: DateListFieldProps ) {
	return (
		<div className="rv-row">
			<DateField
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Add a date', 'reservant' ) }
				value={ value }
				onChange={ onChange }
			/>
			<Button variant="secondary" disabled={ ! canAdd } onClick={ onAdd }>
				{ __( 'Add to the list', 'reservant' ) }
			</Button>
		</div>
	);
}
