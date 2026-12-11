import {
  FeeComponentApplicability,
  FeeComponentPricingType,
} from '../../database/schemas/fee-structure.schema';
import {
  getFeeStructureStartingAmount,
  resolveFeeComponentPricing,
} from './fee-pricing.utils';

describe('fee component pricing', () => {
  const busComponent = {
    name: 'School Bus Fee',
    amount: 0,
    isOptional: false,
    pricingType: FeeComponentPricingType.DISTANCE_TIERED,
    appliesTo: FeeComponentApplicability.TRANSPORT_USERS,
    distanceTiers: [
      { maxDistanceKm: 5, amount: 1000 },
      { maxDistanceKm: 10, amount: 1500 },
      { maxDistanceKm: null, amount: 2000 },
    ],
  };

  it('keeps legacy fixed components applicable to all students', () => {
    expect(resolveFeeComponentPricing({
      name: 'Tuition',
      amount: 5000,
      isOptional: false,
    })).toEqual({ status: 'included', amount: 5000 });
  });

  it('does not charge distance-based fees to students not using transport', () => {
    expect(resolveFeeComponentPricing(busComponent, { usesTransport: false })).toEqual({
      status: 'excluded',
    });
  });

  it.each([
    [5, 1000, '0-5 km'],
    [7, 1500, 'Over 5-10 km'],
    [12, 2000, 'Over 10 km'],
  ])('uses the correct inclusive upper distance band for %s km', (distanceKm, amount, distanceBand) => {
    expect(resolveFeeComponentPricing(busComponent, {
      usesTransport: true,
      distanceKm,
    })).toMatchObject({
      status: 'included',
      amount,
      distanceKm,
      distanceBand,
    });
  });

  it('reports a missing distance instead of silently charging a default amount', () => {
    expect(resolveFeeComponentPricing(busComponent, { usesTransport: true })).toEqual({
      status: 'missing_distance',
    });
  });

  it('calculates the structure starting amount using the lowest variable tier', () => {
    expect(getFeeStructureStartingAmount([
      { name: 'Tuition', amount: 5000, isOptional: false },
      busComponent,
    ])).toBe(6000);
  });
});
