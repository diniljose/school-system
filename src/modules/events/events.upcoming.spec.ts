import { EventsService } from './events.service';
import { EventStatus } from '../../database/schemas/event.schema';

describe('EventsService upcoming filter', () => {
  const makeService = (captured: any[]) => {
    const query: any = {};
    ['populate', 'skip', 'limit', 'sort'].forEach(m => (query[m] = () => query));
    query.then = (r: any) => Promise.resolve([]).then(r);
    const model: any = {
      find: (f: any) => { captured.push(f); return query; },
      countDocuments: () => Promise.resolve(0),
    };
    const svc = new EventsService(model, {} as any);
    (svc as any).getEventModel = async () => model;
    return svc;
  };

  it('includes events from local midnight and events still running', async () => {
    const captured: any[] = [];
    const svc = makeService(captured);
    const midnight = '2026-12-11T21:00:00.000Z'; // 00:00 in Riyadh
    await svc.findAll('64b000000000000000000001', { upcoming: true, fromDate: midnight, limit: 5 } as any, { isTenantUser: true, schoolCode: 'X' } as any);
    const f = captured[0];
    const cond = f.$and[0].$or;
    expect(cond[0].startDate.$gte.toISOString()).toBe(midnight);
    expect(cond[1].endDate.$gte).toBeInstanceOf(Date);
    expect(f.status).toEqual({ $ne: EventStatus.CANCELLED });
  });

  it('combines upcoming with search without overwriting either condition', async () => {
    const captured: any[] = [];
    const svc = makeService(captured);
    await svc.findAll('64b000000000000000000001', { upcoming: true, search: 'sports (day)' } as any, { isTenantUser: true, schoolCode: 'X' } as any);
    const f = captured[0];
    expect(f.$and).toHaveLength(2);
    expect(f.$and[1].$or[0].title.$regex).toBe('sports \\(day\\)');
  });

  it('normal date-range listing is unchanged', async () => {
    const captured: any[] = [];
    const svc = makeService(captured);
    await svc.findAll('64b000000000000000000001', { fromDate: '2026-01-01', toDate: '2026-12-31' } as any, { isTenantUser: true, schoolCode: 'X' } as any);
    expect(captured[0].startDate.$gte).toEqual(new Date('2026-01-01'));
    expect(captured[0].$and).toBeUndefined();
  });
});
