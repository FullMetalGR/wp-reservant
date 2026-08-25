import { useState } from '@wordpress/element';
import type { ResourceSaveInput } from '../../api/queries';
import type { Resource } from '../../api/types';

/** A weekly rule with a stable client-only key (`RuleInput` itself carries none) so add/remove never re-keys an unrelated row. */
export interface RuleRow {
	key: string;
	weekday: number;
	start_time: string;
	end_time: string;
}

let nextRuleKey = 0;
function newRuleKey(): string {
	nextRuleKey += 1;
	return `rule-${ nextRuleKey }`;
}

function rulesFromResource( resource: Resource | null ): RuleRow[] {
	if ( null === resource ) {
		return [];
	}
	return resource.rules.map( ( rule ) => ( { key: newRuleKey(), weekday: rule.weekday, start_time: rule.start_time, end_time: rule.end_time } ) );
}

export interface StaffFormState {
	name: string;
	email: string;
	status: Resource[ 'status' ];
}

function blankStaffForm(): StaffFormState {
	return { name: '', email: '', status: 'active' };
}

function formFromResource( resource: Resource ): StaffFormState {
	return { name: resource.name, email: resource.email ?? '', status: resource.status };
}

/**
 * What the drawer opened with (or last saved) - the reference the discard prompt compares against
 * before letting a dismissal throw the editor away. The two collections are held in CANONICAL
 * string form: `serviceIds` sorted (a checkbox unticked and re-ticked lands the id back at the end
 * of the array, and prompting over pure reordering would teach the admin the prompt cries wolf),
 * and `rules` sorted the same way for the same reason, with the client-only row keys excluded -
 * they exist for React, not for the record.
 */
interface StaffBaseline {
	form: StaffFormState;
	wpUserId: number | null;
	serviceIds: string;
	rules: string;
}

function canonicalServiceIds( serviceIds: number[] ): string {
	return [ ...serviceIds ].sort( ( a, b ) => a - b ).join( ',' );
}

function canonicalRules( rules: RuleRow[] ): string {
	// Weekday is a single digit (1-7), so sorting the formatted strings sorts by weekday then
	// times without a comparator of its own.
	return rules
		.map( ( rule ) => `${ rule.weekday } ${ rule.start_time }-${ rule.end_time }` )
		.sort()
		.join( '|' );
}

function staffBaseline( form: StaffFormState, wpUserId: number | null, serviceIds: number[], rules: RuleRow[] ): StaffBaseline {
	return { form, wpUserId, serviceIds: canonicalServiceIds( serviceIds ), rules: canonicalRules( rules ) };
}

/** Field-by-field like `ServicesScreen`'s `isDirty` - every compared value is a string, boolean or null, so `!==` is exact. */
function isStaffDirty(
	form: StaffFormState,
	wpUserId: number | null,
	serviceIds: number[],
	rules: RuleRow[],
	baseline: StaffBaseline
): boolean {
	return (
		form.name !== baseline.form.name ||
		form.email !== baseline.form.email ||
		form.status !== baseline.form.status ||
		wpUserId !== baseline.wpUserId ||
		canonicalServiceIds( serviceIds ) !== baseline.serviceIds ||
		canonicalRules( rules ) !== baseline.rules
	);
}

/** What `useStaffForm()` hands the screen and the drawer: the form quartet, its mutators, and the dirty check. */
export interface StaffFormEditor {
	form: StaffFormState;
	patchForm: ( patch: Partial< StaffFormState > ) => void;
	wpUserId: number | null;
	setWpUserId: ( id: number | null ) => void;
	serviceIds: number[];
	toggleService: ( serviceId: number, checked: boolean ) => void;
	rules: RuleRow[];
	addRule: ( weekday: number ) => void;
	removeRule: ( key: string ) => void;
	changeRule: ( key: string, patch: Partial< Pick< RuleRow, 'start_time' | 'end_time' > > ) => void;
	seedFrom: ( resource: Resource ) => void;
	reset: () => void;
	isDirty: () => boolean;
	savePayload: ( selectedId: number | null ) => ResourceSaveInput;
}

/**
 * The staff editor's form state (identity fields, linked WP user, service links, weekly rules) and
 * the baseline it is compared against. Seeding happens ONLY through an explicit `seedFrom()` or
 * `reset()` call (a row click, a save's own `onSuccess`, or "New staff member") - never through an
 * effect keyed on fetched data, so a background refetch can never overwrite unsaved local edits
 * (rules mid-build, a service just ticked) underneath an open form.
 */
export function useStaffForm(): StaffFormEditor {
	const [ form, setForm ] = useState< StaffFormState >( blankStaffForm() );
	const [ wpUserId, setWpUserId ] = useState< number | null >( null );
	const [ serviceIds, setServiceIds ] = useState< number[] >( [] );
	const [ rules, setRules ] = useState< RuleRow[] >( [] );
	const [ baseline, setBaseline ] = useState< StaffBaseline >( staffBaseline( blankStaffForm(), null, [], [] ) );

	function seedFrom( resource: Resource ): void {
		const nextForm = formFromResource( resource );
		const nextRules = rulesFromResource( resource );
		setForm( nextForm );
		setWpUserId( resource.wp_user_id );
		setServiceIds( resource.service_ids );
		setRules( nextRules );
		setBaseline( staffBaseline( nextForm, resource.wp_user_id, resource.service_ids, nextRules ) );
	}

	function reset(): void {
		setForm( blankStaffForm() );
		setWpUserId( null );
		setServiceIds( [] );
		setRules( [] );
		setBaseline( staffBaseline( blankStaffForm(), null, [], [] ) );
	}

	function patchForm( patch: Partial< StaffFormState > ): void {
		setForm( ( current ) => ( { ...current, ...patch } ) );
	}

	function toggleService( serviceId: number, checked: boolean ): void {
		setServiceIds( ( current ) => ( checked ? [ ...current, serviceId ] : current.filter( ( id ) => id !== serviceId ) ) );
	}

	function addRule( weekday: number ): void {
		setRules( ( current ) => [ ...current, { key: newRuleKey(), weekday, start_time: '09:00', end_time: '17:00' } ] );
	}

	function removeRule( key: string ): void {
		setRules( ( current ) => current.filter( ( rule ) => rule.key !== key ) );
	}

	function changeRule( key: string, patch: Partial< Pick< RuleRow, 'start_time' | 'end_time' > > ): void {
		setRules( ( current ) => current.map( ( rule ) => ( rule.key === key ? { ...rule, ...patch } : rule ) ) );
	}

	function isDirty(): boolean {
		return isStaffDirty( form, wpUserId, serviceIds, rules, baseline );
	}

	function savePayload( selectedId: number | null ): ResourceSaveInput {
		return {
			id: selectedId ?? undefined,
			name: form.name,
			email: '' === form.email.trim() ? null : form.email,
			wp_user_id: wpUserId,
			status: form.status,
			service_ids: serviceIds,
			rules: rules.map( ( rule ) => ( { weekday: rule.weekday, start_time: rule.start_time, end_time: rule.end_time } ) ),
		};
	}

	return {
		form,
		patchForm,
		wpUserId,
		setWpUserId,
		serviceIds,
		toggleService,
		rules,
		addRule,
		removeRule,
		changeRule,
		seedFrom,
		reset,
		isDirty,
		savePayload,
	};
}
