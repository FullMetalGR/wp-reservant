<?php
declare( strict_types=1 );

namespace Reservant\Infrastructure\Db;

/**
 * The business itself, as a staff member.
 *
 * Appointments need somebody to perform them, and a site that has bought the appointments module
 * alone has bought no way to create one - the `staff` addon is what sells MANAGEMENT of more than
 * one. So every site gets exactly one ordinary `reservant_resources` row standing for the business,
 * written whether the addon is present or not.
 *
 * **The row is ordinary on purpose.** Nothing about it is special-cased in the engine: availability,
 * chains, holds and bookings go on asking a resource what its hours are and never learn that this
 * one means "us". That is what "the engine stays entitlement-blind" buys - no query anywhere gains
 * an `IF licensed` arm, and buying the addon later turns this row into an editable, renameable
 * staff member that keeps every rule and every booking it already had.
 *
 * Only the SURFACES know. The Staff screen does not render it while the addon is off, its hours are
 * edited through Settings > Opening hours instead, and a notification template names the staff
 * member only when the booking's resource is not this one - which is why `isImplicit()` exists and
 * why it is a stored-id comparison rather than a licence lookup. An email is not a place to ask what
 * a site has paid for.
 */
final class ImplicitResource {

	/**
	 * Where the id lives. Its own option rather than a column or a `reservant_settings` field: the
	 * row is ordinary, so there is no column to flag it with, and `Settings` is round-tripped by the
	 * admin SPA on every save - an id in there would be rewritable by anyone who can edit settings.
	 */
	public const OPTION = 'reservant_implicit_resource_id';

	/**
	 * The id of this site's implicit staff member, creating the row if it is not there yet.
	 *
	 * Idempotent because it has two callers that cannot know about each other - `Migrations::run()`
	 * on install and upgrade, and `/admin/opening-hours` on a site whose migration predates the
	 * feature. A second row would be worse than a missing one: two implicit staff members double
	 * every appointment's availability, and nothing on any screen would show why.
	 *
	 * The stored id is re-checked against the table rather than trusted, because the row can be
	 * deleted (an owner who bought the addon, renamed it and then removed it) while the option
	 * survives - and an id pointing at nothing would take availability with it.
	 */
	public static function ensure( \wpdb $db ): int {
		$repository = new ResourceRepository( $db );

		$stored = self::id();
		if ( 0 !== $stored && null !== $repository->find( $stored ) ) {
			return $stored;
		}

		$id = $repository->insert(
			array(
				'name'   => self::businessName(),
				'status' => 'active',
			)
		);
		update_option( self::OPTION, $id, false );
		return $id;
	}

	/** The stored id, or 0 when this site has not written one yet. Never creates anything. */
	public static function id(): int {
		return (int) get_option( self::OPTION, 0 );
	}

	/** Whether the given resource IS the business rather than somebody who works for it. */
	public static function isImplicit( int $resourceId ): bool {
		$implicit = self::id();
		return 0 !== $implicit && $implicit === $resourceId;
	}

	/**
	 * What to call it. The site's own name, so an owner who does buy the addon meets a staff member
	 * they recognise rather than a row called "Default" that they have to work out.
	 *
	 * A site with a blank name falls back rather than writing an empty one, because the name is what
	 * a template prints and a nameless staff member reads as a bug.
	 */
	private static function businessName(): string {
		$name = trim( (string) get_bloginfo( 'name' ) );
		return '' === $name ? __( 'The business', 'reservant' ) : $name;
	}
}
