<?php
declare( strict_types=1 );

namespace Reservant\Domain\Seating;

/**
 * One seat of a `SeatMapLayout`, in grid coordinates. Only seats exist: an aisle or a blocked
 * cell is an absent (row, col), which is what lets a map draw a U without a cell kind.
 *
 * `named` marks a label the admin typed over the auto name; it is what the editor reads back to
 * know which labels are pinned, and what keeps a repaint from renaming them. `zoneIndex` points
 * into the layout's zone list - storage swaps it for a zone id.
 */
final class Seat {

	public function __construct(
		public readonly string $label,
		public readonly bool $named,
		public readonly int $sortRow,
		public readonly int $sortCol,
		public readonly ?int $zoneIndex,
	) {}
}
