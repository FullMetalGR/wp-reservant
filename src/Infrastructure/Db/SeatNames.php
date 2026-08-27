<?php
declare( strict_types=1 );

namespace Reservant\Infrastructure\Db;

/**
 * THE resolution from a booking item's seat claim to the seat's name and its zone's - one
 * implementation with three renderings. Every surface that says a seat's name resolves it here:
 * the guest wire's edge enrichment (`Rest\PresentsBookings`), the admin's list and detail reads
 * (`BookingRepository`), and through the latter the customer emails' seat sentence
 * (`Notifications\BookingEmails::itemLine()`). It used to live as two SQL statements - an IN()
 * batch on the guest side and a per-booking JOIN on the admin side - whose shapes had already
 * drifted; a change to the resolution (a section prefix, a deleted zone's name policy) was two
 * edits that had to agree.
 *
 * A claim whose seat row is gone stays unenriched and the payload simply omits the label; an
 * unzoned seat's `zone_name` is null. The methods are static and take `\wpdb` because the guest
 * wire enriches at the edge without holding a repository - ADR 0001's knock-on ruling keeps
 * `findByUuid()` a bare read, so enrichment cannot live inside it.
 */
final class SeatNames {

	/**
	 * One booking's items enriched in one act: collect the claims, resolve them in one IN()
	 * query, stitch the names on.
	 *
	 * @param list<array<string, mixed>> $items
	 * @return list<array<string, mixed>>
	 */
	public static function enrich( \wpdb $db, array $items ): array {
		return self::apply( $items, self::forClaims( $db, self::claims( $items ) ) );
	}

	/**
	 * The claim ids an item list carries - exposed so a paged read can pool the claims of MANY
	 * bookings into one `forClaims()` call instead of one query per row.
	 *
	 * @param list<array<string, mixed>> $items
	 * @return list<int>
	 */
	public static function claims( array $items ): array {
		$ids = array();
		foreach ( $items as $item ) {
			if ( null !== ( $item['seat_claim'] ?? null ) ) {
				$ids[] = (int) $item['seat_claim'];
			}
		}
		return $ids;
	}

	/**
	 * The one query: each claimed seat's label and its zone's name.
	 *
	 * @param list<int> $claimIds
	 * @return array<int, array{seat_label: string, zone_name: string|null}>
	 */
	public static function forClaims( \wpdb $db, array $claimIds ): array {
		if ( array() === $claimIds ) {
			return array();
		}
		$p    = $db->prefix;
		$in   = implode( ',', array_map( 'intval', $claimIds ) );
		$rows = $db->get_results(
			"SELECT s.id, s.seat_label, z.name AS zone_name
			 FROM {$p}reservant_seats s
			 LEFT JOIN {$p}reservant_seat_map_zones z ON z.id = s.zone_id
			 WHERE s.id IN ({$in})", // phpcs:ignore WordPress.DB.PreparedSQL -- $in is integers built above.
			ARRAY_A
		);
		$byId = array();
		foreach ( $rows as $row ) {
			$byId[ (int) $row['id'] ] = array(
				'seat_label' => (string) $row['seat_label'],
				'zone_name'  => null === $row['zone_name'] ? null : (string) $row['zone_name'],
			);
		}
		return $byId;
	}

	/**
	 * The names stitched onto their items. A claimless item, or a claim the map no longer
	 * answers for, passes through untouched - the wire then omits the label keys entirely.
	 *
	 * @param list<array<string, mixed>>                                     $items
	 * @param array<int, array{seat_label: string, zone_name: string|null}> $names
	 * @return list<array<string, mixed>>
	 */
	public static function apply( array $items, array $names ): array {
		if ( array() === $names ) {
			return $items;
		}
		return array_map(
			static function ( array $item ) use ( $names ): array {
				$seat = $names[ (int) ( $item['seat_claim'] ?? 0 ) ] ?? null;
				if ( null !== $seat ) {
					$item['seat_label'] = $seat['seat_label'];
					$item['zone_name']  = $seat['zone_name'];
				}
				return $item;
			},
			$items
		);
	}
}
