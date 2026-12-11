import { validate } from 'class-validator';
import { PaymentMethod, RecordPaymentDto } from './record-payment.dto';

describe('RecordPaymentDto', () => {
  it.each(Object.values(PaymentMethod))('accepts payment method %s', async (method) => {
    const dto = Object.assign(new RecordPaymentDto(), { amount: 100, method });
    expect(await validate(dto)).toHaveLength(0);
  });

  it('rejects unsupported payment methods', async () => {
    const dto = Object.assign(new RecordPaymentDto(), { amount: 100, method: 'unsupported' });
    const errors = await validate(dto);

    expect(errors.some((error) => error.property === 'method')).toBe(true);
  });
});
