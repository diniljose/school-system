import {
  FeeComponent,
  FeeComponentApplicability,
  FeeComponentPricingType,
} from '../../database/schemas/fee-structure.schema';

export interface StudentTransportInfo {
  usesTransport?: boolean;
  distanceKm?: number;
}

export type FeeComponentResolution =
  | { status: 'excluded' }
  | { status: 'missing_distance' }
  | { status: 'included'; amount: number; distanceKm?: number; distanceBand?: string };

export function getFeeStructureStartingAmount(components: FeeComponent[]): number {
  return components.reduce((total, component) => {
    if (component.pricingType !== FeeComponentPricingType.DISTANCE_TIERED) {
      return total + (component.amount || 0);
    }

    const lowestTier = component.distanceTiers?.reduce(
      (lowest, tier) => Math.min(lowest, tier.amount),
      Number.POSITIVE_INFINITY,
    );
    return total + (Number.isFinite(lowestTier) ? lowestTier : 0);
  }, 0);
}

export function resolveFeeComponentPricing(
  component: FeeComponent,
  transportInfo?: StudentTransportInfo,
): FeeComponentResolution {
  const isDistanceTiered = component.pricingType === FeeComponentPricingType.DISTANCE_TIERED;
  const appliesTo = isDistanceTiered
    ? FeeComponentApplicability.TRANSPORT_USERS
    : component.appliesTo || FeeComponentApplicability.ALL_STUDENTS;

  if (appliesTo === FeeComponentApplicability.TRANSPORT_USERS && !transportInfo?.usesTransport) {
    return { status: 'excluded' };
  }

  if (!isDistanceTiered) {
    return {
      status: 'included',
      amount: component.amount || 0,
    };
  }

  const distanceKm = transportInfo?.distanceKm;
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm < 0) {
    return { status: 'missing_distance' };
  }

  const tiers = component.distanceTiers || [];
  const tierIndex = tiers.findIndex(
    tier => tier.maxDistanceKm == null || distanceKm <= tier.maxDistanceKm,
  );
  if (tierIndex < 0) {
    return { status: 'missing_distance' };
  }

  const tier = tiers[tierIndex];
  const previousMax = tierIndex > 0 ? tiers[tierIndex - 1].maxDistanceKm : null;
  const distanceBand = tier.maxDistanceKm == null
    ? previousMax == null ? 'All distances' : `Over ${previousMax} km`
    : previousMax == null
      ? `0-${tier.maxDistanceKm} km`
      : `Over ${previousMax}-${tier.maxDistanceKm} km`;

  return {
    status: 'included',
    amount: tier.amount,
    distanceKm,
    distanceBand,
  };
}
