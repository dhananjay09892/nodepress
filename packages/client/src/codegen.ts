import type { JsonSchema, OpenApiDocument } from './client.js';

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const META_PREFIX = 'ContentMeta_';

function key(name: string): string {
  return IDENTIFIER.test(name) ? name : JSON.stringify(name);
}

function pascal(name: string): string {
  const words = name.split(/[^A-Za-z0-9]+/).filter((w) => w !== '');
  const joined = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  return /^[0-9]/.test(joined) ? `_${joined}` : joined || 'Unnamed';
}

/** The TypeScript type of a JSON schema, for the subset the NodePress OpenAPI document uses. */
export function schemaToType(schema: JsonSchema | undefined): string {
  if (!schema) return 'unknown';
  if (schema.$ref) {
    const name = schema.$ref.split('/').pop() ?? '';
    return name === 'Block' || name === 'Term' ? name : 'unknown';
  }
  const alternatives = schema.anyOf ?? schema.oneOf;
  if (alternatives) {
    return unique(alternatives.map((s) => schemaToType(s))).join(' | ') || 'unknown';
  }
  if (schema.enum) {
    return unique(schema.enum.map((v) => JSON.stringify(v))).join(' | ') || 'never';
  }
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length === 0) return 'unknown';
  return unique(types.map((t) => one(t, schema))).join(' | ');
}

function one(type: string, schema: JsonSchema): string {
  switch (type) {
    case 'string':
      return 'string';
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array': {
      const item = schemaToType(schema.items);
      return /[|&]/.test(item) ? `(${item})[]` : `${item}[]`;
    }
    case 'object':
      return objectType(schema);
    default:
      return 'unknown';
  }
}

function objectType(schema: JsonSchema): string {
  const properties = Object.entries(schema.properties ?? {});
  if (properties.length === 0) return 'Record<string, unknown>';
  const required = new Set(schema.required);
  return `{ ${properties
    .map(([name, s]) => `${key(name)}${required.has(name) ? '' : '?'}: ${schemaToType(s)}`)
    .join('; ')} }`;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/** `{ anyOf: [schema, null] }` (a field that is not required) means "optional `schema`". */
function withoutNull(schema: JsonSchema): JsonSchema {
  const alternatives = schema.anyOf;
  if (!alternatives) return schema;
  const rest = alternatives.filter((s) => !(s.type === 'null' && !s.enum));
  return rest.length === 1 && rest[0] ? rest[0] : { anyOf: rest };
}

/**
 * Turns the custom field schemas of an OpenAPI document (`/api/v1/openapi.json`) into TypeScript
 * source: one `<Type>Meta` interface per content type plus a `ContentMeta` map from type name to
 * interface. Write the result to a file and pass the interfaces to `client.content<PostMeta>('post')`.
 */
export function generateTypes(document: OpenApiDocument): string {
  const schemas = document.components?.schemas ?? {};
  const lines = [
    '// Generated from the NodePress OpenAPI document. Do not edit by hand.',
    "import type { Block } from '@nodepress/client';",
    '',
  ];
  const map: string[] = [];
  const used = new Set<string>();
  for (const [name, schema] of Object.entries(schemas)) {
    if (!name.startsWith(META_PREFIX)) continue;
    const typeName = name.slice(META_PREFIX.length);
    let interfaceName = `${pascal(typeName)}Meta`;
    for (let n = 2; used.has(interfaceName); n++) interfaceName = `${pascal(typeName)}${n}Meta`;
    used.add(interfaceName);
    const required = new Set(schema.required);
    if (schema.description) lines.push(`/** ${schema.description.replace(/\*\//g, '* /')} */`);
    lines.push(`export interface ${interfaceName} {`);
    for (const [field, fieldSchema] of Object.entries(schema.properties ?? {})) {
      const description = fieldSchema.description;
      if (description) lines.push(`  /** ${description.replace(/\*\//g, '* /')} */`);
      const type = schemaToType(withoutNull(fieldSchema));
      lines.push(`  ${key(field)}${required.has(field) ? '' : '?'}: ${type};`);
    }
    lines.push('}', '');
    map.push(`  ${key(typeName)}: ${interfaceName};`);
  }
  lines.push('/** Content type name to the type of its custom fields. */');
  lines.push(
    map.length > 0
      ? `export interface ContentMeta {\n${map.join('\n')}\n}`
      : 'export type ContentMeta = Record<string, never>;',
  );
  return `${lines.join('\n')}\n`;
}
