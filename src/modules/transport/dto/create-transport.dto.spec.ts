import { validateSync } from 'class-validator';
import { CreateTransportDto } from './create-transport.dto';

describe('CreateTransportDto', () => {
  const validVehicle = (): CreateTransportDto =>
    Object.assign(new CreateTransportDto(), {
      vehicleNumber: 'E2E-QA-VEH-001',
      vehicleType: 'bus',
      capacity: 20,
      routeName: 'E2E Route QA',
    });

  it('accepts a complete vehicle payload with an integer capacity', () => {
    expect(validateSync(validVehicle())).toHaveLength(0);
  });

  it('rejects fractional vehicle capacities', () => {
    const dto = validVehicle();
    dto.capacity = 20.5;

    expect(validateSync(dto).some((error) => error.property === 'capacity')).toBe(true);
  });
});
