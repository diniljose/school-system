export enum StudentStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
  GRADUATED = 'graduated',
  TRANSFERRED_OUT = 'transferred_out',
  TRANSFERRED_IN = 'transferred_in',
  DROPPED = 'dropped',
  SUSPENDED = 'suspended',
  PENDING_APPROVAL = 'pending_approval',  // New: For self-registered students awaiting class teacher approval
  REJECTED = 'rejected',                  // New: For rejected registrations
}

export enum PromotionStatus {
  PROMOTED = 'promoted',
  RETAINED = 'retained',
  GRADUATED = 'graduated',
  PENDING = 'pending',
}

export enum FeeStatus {
  PENDING = 'pending',
  PARTIAL = 'partial',
  PAID = 'paid',
  OVERDUE = 'overdue',
  WAIVED = 'waived',
}

export enum AttendanceStatus {
  PRESENT = 'present',
  ABSENT = 'absent',
  LATE = 'late',
  HALF_DAY = 'half_day',
  EXCUSED = 'excused',
}
