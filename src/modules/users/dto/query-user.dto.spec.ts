import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { QueryUserDto } from './query-user.dto';

describe('QueryUserDto', () => {
  it('parses isActive=false from the query string as false', () => {
    const dto = plainToInstance(QueryUserDto, { isActive: 'false' });
    expect(dto.isActive).toBe(false);
    expect(validateSync(dto)).toHaveLength(0);
  });

  it('parses isActive=true as true', () => {
    expect(plainToInstance(QueryUserDto, { isActive: 'true' }).isActive).toBe(true);
  });

  it('caps page size to protect the database', () => {
    const dto = plainToInstance(QueryUserDto, { limit: '5000' });
    expect(validateSync(dto).map(e => e.property)).toContain('limit');
  });
});
