<?php
declare( strict_types=1 );

namespace Reservant\Domain\Seating;

/**
 * A seat map layout payload that cannot be honoured. The message is the admin-facing sentence:
 * `SeatMapsAdminController` forwards it verbatim in a 400, the channel `SpecParseError` used
 * before the grid editor replaced the text spec.
 */
final class LayoutError extends \InvalidArgumentException {
}
