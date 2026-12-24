import type { LlmRequest } from '../contracts.ts';

type Schema = Record<string, unknown>;

/** The shape in words, for services that do not enforce it. Some accept a schema and silently ignore it. */
export function describeShape({ schema }: NonNullable<LlmRequest['json']>): string {
  return `Answer with JSON only, without a code block and without any other text. It must match this JSON Schema:
${JSON.stringify(schema)}`;
}

const LIMITS = new Set([
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minItems',
  'maxItems',
  'uniqueItems',
]);

/** Claude refuses schemas with limits on numbers and lists. In the description the model still reads them. */
export function withoutLimits(schema: Schema): Schema {
  const result: Schema = {};
  const limits: string[] = [];
  for (const [key, value] of Object.entries(schema)) {
    if (LIMITS.has(key)) limits.push(`${key}: ${value}`);
    else if (key === 'properties' || key === '$defs') {
      const named = Object.entries(value as Record<string, Schema>);
      result[key] = Object.fromEntries(named.map(([name, child]) => [name, withoutLimits(child)]));
    } else if (key === 'items') result[key] = withoutLimits(value as Schema);
    else if (key === 'anyOf' || key === 'allOf') result[key] = (value as Schema[]).map(withoutLimits);
    else result[key] = value;
  }
  if (limits.length > 0) {
    result.description = [schema.description, `(${limits.join(', ')})`].filter(Boolean).join(' ');
  }
  return result;
}
