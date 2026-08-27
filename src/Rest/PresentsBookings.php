<?php
declare( strict_types=1 );

namespace Reservant\Rest;

/**
 * The booking presenter for the guest surface, shared by every controller that returns one.
 *
 * The field list and the contact-details rule both live in `BookingPayload`; this trait is the
 * guest-side entry point to it. A caller here holds a signed manage token (or
 * `reservant_manage_bookings`, which `Routes::guard()` accepts in its place), so the booking is
 * theirs to read in full - the capability branch belongs on the admin surface, not this one.
 */
trait PresentsBookings {

	/**
	 * @param array<string, mixed> $booking `BookingRepository::findByUuid()` shape
	 * @return array<string, mixed>
	 */
	private function presentBooking( array $booking ): array {
		return BookingPayload::present( self::withSeatNames( $this->db, $booking ), true );
	}

	/**
	 * Items enriched with their claimed seat's name and zone, so no guest surface ever shows a
	 * raw seat id. `findByUuid()` deliberately reads bare item rows - it is the engine's own
	 * read, on paths that never present anything - so the resolution lives HERE, at the wire's
	 * edge, as one IN() query per booking. This trait fronts every surface that needs it: the
	 * hold 201 the widget's review step renders, the guest's manage reads, and every
	 * confirm/cancel/reschedule answer. A claim whose seat row is gone stays unenriched and the
	 * payload simply omits the label - `BookingPayload` emits only what the row carries.
	 *
	 * @param array<string, mixed> $booking
	 * @return array<string, mixed>
	 */
	private static function withSeatNames( \wpdb $db, array $booking ): array {
		/** @var list<array<string, mixed>> $items */
		$items = is_array( $booking['items'] ?? null ) ? $booking['items'] : array();
		$ids   = array();
		foreach ( $items as $item ) {
			if ( null !== ( $item['seat_claim'] ?? null ) ) {
				$ids[] = (int) $item['seat_claim'];
			}
		}
		if ( array() === $ids ) {
			return $booking;
		}

		$p    = $db->prefix;
		$in   = implode( ',', $ids );
		$rows = $db->get_results(
			"SELECT s.id, s.seat_label, z.name AS zone_name
			 FROM {$p}reservant_seats s
			 LEFT JOIN {$p}reservant_seat_map_zones z ON z.id = s.zone_id
			 WHERE s.id IN ({$in})", // phpcs:ignore WordPress.DB.PreparedSQL -- $in is integers built above.
			ARRAY_A
		);
		$byId = array();
		foreach ( $rows as $row ) {
			$byId[ (int) $row['id'] ] = $row;
		}

		$booking['items'] = array_map(
			static function ( array $item ) use ( $byId ): array {
				$seat = $byId[ (int) ( $item['seat_claim'] ?? 0 ) ] ?? null;
				if ( null !== $seat ) {
					$item['seat_label'] = (string) $seat['seat_label'];
					$item['zone_name']  = null === $seat['zone_name'] ? null : (string) $seat['zone_name'];
				}
				return $item;
			},
			$items
		);
		return $booking;
	}
}
