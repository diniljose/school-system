import { BadRequestException, ValidationError } from '@nestjs/common';

/** "contact.email" → "Email", "firstName" → "First name", "guardianPhone" → "Guardian phone" */
export function fieldLabel(path: string): string {
  const last = String(path || '').split('.').filter(p => !/^\d+$/.test(p)).pop() || 'This field';
  const words = last.replace(/Id$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  const fixes: Record<string, string> = { dob: 'date of birth', 'date of birth': 'date of birth', 'current class': 'class', 'current section': 'section', 'current academic year': 'academic year' };
  const w = fixes[words] || words;
  return w.charAt(0).toUpperCase() + w.slice(1);
}

const nums = (m: string) => (m.match(/-?\d+(\.\d+)?/g) || []).map(Number);

/** One plain-English sentence for the first problem of a field. */
function sentence(path: string, constraints: Record<string, string>): string {
  const L = fieldLabel(path);
  const keys = Object.keys(constraints);
  const pick = ['whitelistValidation', 'isNotEmpty', 'isDefined', 'isEmail', 'isMongoId', 'isEnum', 'isIn', 'isDateString', 'isDate', 'minLength', 'maxLength', 'isLength', 'min', 'max', 'isInt', 'isNumber', 'isBoolean', 'matches', 'isString', 'isArray', 'arrayMinSize']
    .find(k => keys.includes(k)) || keys[0];
  const raw = constraints[pick] || '';
  // a message written by hand in the form's rules is already plain: keep it (default messages start with the field's code name)
  const prop = path.split('.').pop() || '';
  const isDefault = pick === 'whitelistValidation' || raw.startsWith(prop + ' ') || raw.startsWith('each value in ') || raw.startsWith('nested property ');
  if (!isDefault && raw) return /[.!?]$/.test(raw) ? raw : raw + '.';
  // a list where one entry is wrong ("each value in keepBack must be a mongodb id")
  if (raw.startsWith('each value in ')) return `One of the choices in "${L}" is not valid. Pick again from the list.`;
  switch (pick) {
    case 'whitelistValidation': return `${L} is not something this form accepts.`;
    case 'isNotEmpty': case 'isDefined': return `${L} is required.`;
    case 'isEmail': return `Enter a full email address for ${L.toLowerCase()}, like name@school.com.`;
    case 'isMongoId': return `Choose a ${L.toLowerCase()} from the list.`;
    case 'isEnum': case 'isIn': return `Choose a valid ${L.toLowerCase()}.`;
    case 'isDateString': case 'isDate': return `Enter a valid date for ${L.toLowerCase()}.`;
    case 'minLength': return `${L} must be at least ${nums(raw)[0] ?? ''} characters.`;
    case 'maxLength': return `${L} can be at most ${nums(raw)[0] ?? ''} characters.`;
    case 'isLength': { const n = nums(raw); return n.length > 1 ? `${L} must be ${n[0]} to ${n[1]} characters.` : `${L} has the wrong length.`; }
    case 'min': return `${L} must be ${nums(raw)[0] ?? 0} or more.`;
    case 'max': return `${L} must be ${nums(raw)[0] ?? 0} or less.`;
    case 'isInt': return `${L} must be a whole number.`;
    case 'isNumber': return `${L} must be a number.`;
    case 'isBoolean': return `${L} must be yes or no.`;
    case 'isString': return `${L} must be text.`;
    case 'isArray': return `${L} must be a list.`;
    case 'arrayMinSize': return `Add at least ${nums(raw)[0] ?? 1} ${L.toLowerCase()}.`;
    case 'matches': return /phone/i.test(path) ? `Enter a valid ${L.toLowerCase()}: digits only, 7 to 15 of them, an optional + in front.` : `${L} is not in the right format.`;
    default: {
      // custom validators already write a full sentence: keep it, but swap the field's code name for its label
      const s = raw.replace(new RegExp(`^${path.split('.').pop()}\\b`), L);
      return /[.!?]$/.test(s) ? s : s + '.';
    }
  }
}

function collect(errors: ValidationError[], prefix = '', out: string[] = []): string[] {
  for (const e of errors) {
    const path = prefix ? `${prefix}.${e.property}` : e.property;
    if (e.constraints && Object.keys(e.constraints).length) out.push(sentence(path, e.constraints));
    if (e.children?.length) collect(e.children, path, out);
  }
  return out;
}

/** ValidationPipe exceptionFactory: a list of plain sentences, one per field, no repeats. */
export function friendlyValidationErrors(errors: ValidationError[]) {
  const list = [...new Set(collect(errors))];
  return new BadRequestException({ statusCode: 400, error: 'Bad Request', message: list.length ? list : ['Please check the form.'] });
}
