import { __, sprintf } from '@wordpress/i18n';
import { Button, SegmentedControl, TextControl } from '../../components/ui';
import type { ZoneKind } from '../../api/types';
import type { EditorZone } from './layout';
import { nextPaletteSlot, zoneModifierLabel } from './layout';

export interface ZonesPanelProps {
	zones: EditorZone[];
	currency: string;
	disabled: boolean;
	onChange: ( zones: EditorZone[] ) => void;
	/** Deleting is not just a list edit - the parent must also remap tile references (`dropZone()`). */
	onDelete: ( index: number ) => void;
}

const PALETTE_SLOTS = [ 0, 1, 2, 3, 4, 5, 6, 7 ];

/**
 * The zone list beside the grid: name, flat-or-percent modifier, the eight-slot palette, and
 * deletion (which returns the zone's seats to base price - the parent's `dropZone()` does the
 * tile half). Zones save with the map as one layout; there is no per-zone save.
 */
export function ZonesPanel( { zones, currency, disabled, onChange, onDelete }: ZonesPanelProps ) {
	function edit( index: number, patch: Partial< EditorZone > ): void {
		onChange( zones.map( ( zone, at ) => ( at === index ? { ...zone, ...patch } : zone ) ) );
	}

	return (
		<div className="rv-stack">
			{ 0 === zones.length && (
				<p className="rv-faint">
					{ __( 'No zones yet. A zone groups seats and charges above the base price - paint it onto the grid once it exists.', 'reservant' ) }
				</p>
			) }
			{ zones.map( ( zone, index ) => (
				<div className="rv-row" key={ index }>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Zone name', 'reservant' ) }
						value={ zone.name }
						disabled={ disabled }
						onChange={ ( name ) => edit( index, { name } ) }
					/>
					<SegmentedControl< ZoneKind >
						label={ __( 'Modifier type', 'reservant' ) }
						value={ zone.kind }
						options={ [
							{ label: __( 'Amount', 'reservant' ), value: 'flat' },
							{ label: __( 'Percent', 'reservant' ), value: 'percent' },
						] }
						onChange={ ( kind ) => edit( index, { kind } ) }
					/>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 'percent' === zone.kind ? 1 : 0.01 }
						label={ 'percent' === zone.kind ? __( 'Percent on base', 'reservant' ) : __( 'Amount on base', 'reservant' ) }
						help={ zoneModifierLabel( zone, currency ) }
						value={ zone.amountText }
						disabled={ disabled }
						onChange={ ( amountText ) => edit( index, { amountText } ) }
					/>
					<div
						className="rv-row"
						role="group"
						/* translators: %s: the zone's name. */
						aria-label={ sprintf( __( 'Colour for %s', 'reservant' ), zone.name ) }
					>
						{ PALETTE_SLOTS.map( ( slot ) => (
							<button
								key={ slot }
								type="button"
								className={ [ 'rv-swatch', `rv-swatch--${ slot }`, slot === zone.palette_slot ? 'rv-swatch--on' : '' ]
									.filter( Boolean )
									.join( ' ' ) }
								aria-pressed={ slot === zone.palette_slot }
								/* translators: %d: a palette slot number, 1-8. */
								aria-label={ sprintf( __( 'Colour %d', 'reservant' ), slot + 1 ) }
								disabled={ disabled }
								onClick={ () => edit( index, { palette_slot: slot } ) }
							/>
						) ) }
					</div>
					<Button variant="link" isDestructive disabled={ disabled } onClick={ () => onDelete( index ) }>
						{ __( 'Delete zone', 'reservant' ) }
					</Button>
				</div>
			) ) }
			<div>
				<Button
					variant="secondary"
					disabled={ disabled }
					onClick={ () =>
						onChange( [
							...zones,
							{
								name: sprintf(
									/* translators: %d: the new zone's ordinal, purely a starter name. */
									__( 'Zone %d', 'reservant' ),
									zones.length + 1
								),
								palette_slot: nextPaletteSlot( zones ),
								kind: 'flat',
								amountText: '',
							},
						] )
					}
				>
					{ __( 'Add zone', 'reservant' ) }
				</Button>
			</div>
		</div>
	);
}
