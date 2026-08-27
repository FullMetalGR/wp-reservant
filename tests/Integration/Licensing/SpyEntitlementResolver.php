<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Licensing;

use Reservant\Licensing\EntitlementResolver;
use Reservant\Licensing\Entitlements;

/**
 * A resolver a test can install and then interrogate - the `SpyLicenseManager` of plan catalogues.
 *
 * It records every plan identifier it was handed, which is what proves a manager passed on what its
 * validator actually said rather than a value it made up on the way.
 */
final class SpyEntitlementResolver implements EntitlementResolver {

	/** @var list<string> Every plan identifier this resolver was asked about, in order. */
	public array $asked = array();

	public function __construct( private readonly ?Entitlements $answer = null ) {}

	public function resolve( string $plan ): Entitlements {
		$this->asked[] = $plan;
		return $this->answer ?? Entitlements::all();
	}
}
