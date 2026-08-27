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
/** Exported for `settings/OpeningHoursSection`, which edits the same row shape through the same editor. */
export function newRuleKey(): string {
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

/** What `useStaffForm()` hands the member's page: the form quartet and its mutators. */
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
	savePayload: ( selectedId: number | null ) => ResourceSaveInput;
}

/**
 * The staff editor's form state (identity fields, linked WP user, service links, weekly rules).
 * `initial` seeds the FIRST render - the detail page mounts with its resource already resolved,
 * and an effect-seeded form would flash blank for a frame. After that, seeding happens ONLY
 * through an explicit `seedFrom()` or `reset()` call (a save's own `onSuccess`) - never through
 * an effect keyed on fetched data, so a background refetch can never overwrite unsaved local
 * edits (rules mid-build, a service just ticked) underneath an open form.
 */
export function useStaffForm( initial: Resource | null = null ): StaffFormEditor {
	const [ form, setForm ] = useState< StaffFormState >( () =>
		null === initial ? blankStaffForm() : formFromResource( initial )
	);
	const [ wpUserId, setWpUserId ] = useState< number | null >( null === initial ? null : initial.wp_user_id );
	const [ serviceIds, setServiceIds ] = useState< number[] >( null === initial ? [] : initial.service_ids );
	const [ rules, setRules ] = useState< RuleRow[] >( () => rulesFromResource( initial ) );

	function seedFrom( resource: Resource ): void {
		setForm( formFromResource( resource ) );
		setWpUserId( resource.wp_user_id );
		setServiceIds( resource.service_ids );
		setRules( rulesFromResource( resource ) );
	}

	function reset(): void {
		setForm( blankStaffForm() );
		setWpUserId( null );
		setServiceIds( [] );
		setRules( [] );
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
		savePayload,
	};
}
