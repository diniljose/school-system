import { validateSync } from 'class-validator';
import { BulkPromoteDto } from './bulk-promote.dto';

describe('BulkPromoteDto', () => {
  it('accepts frontend class aliases and target academic-year fields', () => {
    const dto = Object.assign(new BulkPromoteDto(), {
      fromClass: '6b18414035ba3b39c0300482',
      toClass: '6b11b7ccf67577fa27d91c62',
      section: 'QA',
      toSection: 'QA',
      fromAcademicYear: '6b1840db35ba3b39c0300462',
      toAcademicYear: '6b11ce5879e7c95c90e1891c',
    });

    expect(validateSync(dto)).toHaveLength(0);
  });

  it('accepts canonical class fields without frontend aliases', () => {
    const dto = Object.assign(new BulkPromoteDto(), {
      classId: '6b18414035ba3b39c0300482',
      toClassId: '6b11b7ccf67577fa27d91c62',
      fromAcademicYear: '6b1840db35ba3b39c0300462',
      toAcademicYear: '6b11ce5879e7c95c90e1891c',
    });

    expect(validateSync(dto)).toHaveLength(0);
  });
});
