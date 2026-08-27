<?php
declare( strict_types=1 );

namespace Reservant\Rest;

use Reservant\Infrastructure\Db\SeatNames;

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
	 * Items are enriched with their claimed seat's name and zone (`SeatNames`), so no guest
	 * surface ever shows a raw seat id. `findByUuid()` deliberately reads bare item rows - it is
	 * the engine's own read, on paths that never present anything - so the resolution happens
	 * HERE, at the wire's edge, as one IN() query per presented booking. This trait fronts every
	 * surface that needs it: the hold 201 the widget's review step renders, the guest's manage
	 * reads, and every confirm/cancel/reschedule answer.
	 *
	 * @param array<string, mixed> $booking `BookingRepository::findByUuid()` shape
	 * @return array<string, mixed>
	 */
	private function presentBooking( array $booking ): array {
		/** @var list<array<string, mixed>> $items */
		$items            = is_array( $booking['items'] ?? null ) ? $booking['items'] : array();
		$booking['items'] = SeatNames::enrich( $this->db, $items );
		return BookingPayload::present( $booking, true );
	}
}
