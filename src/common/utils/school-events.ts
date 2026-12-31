import { EventEmitter } from 'events';

/**
 * Small in-process signals between modules that must not import each other
 * (e.g. Students tells Fees "a student joined this class" so the bill appears at once, not at the next hourly run).
 */
export const schoolEvents = new EventEmitter();
schoolEvents.setMaxListeners(50);

export type StudentPlacedEvent = { schoolCode: string; studentId?: string };
export const STUDENT_PLACED = 'student.placed';
