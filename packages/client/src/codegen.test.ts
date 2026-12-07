import { describe, expect, it } from 'vitest';
import { generateTypes, schemaToType } from './index.js';
import type { OpenApiDocument } from './index.js';

const doc: OpenApiDocument = {
  openapi: '3.1.0',
  info: { title: 'NodePress content API', version: '1.0.0' },
  paths: {},
  components: {
    schemas: {
      Content: { type: 'object' },
      ContentMeta_post: {
        type: 'object',
        description: 'Custom fields of `post`.',
        required: ['subtitle'],
        properties: {
          subtitle: { type: 'string', maxLength: 80 },
          rating: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] },
          featured: { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
          mood: { anyOf: [{ type: 'string', enum: ['calm', 'busy'] }, { type: 'null' }] },
          related: { anyOf: [{ type: 'array', items: { type: 'integer' } }, { type: 'null' }] },
          intro: {
            anyOf: [
              { type: 'array', items: { $ref: '#/components/schemas/Block' } },
              { type: 'null' },
            ],
          },
          'seo-title': {
            anyOf: [{ type: 'string' }, { type: 'null' }],
            description: 'Search title.',
          },
        },
      },
      ContentMeta_case_study: {
        type: 'object',
        properties: { client: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
      },
      ContentMeta_empty: { type: 'object', properties: {} },
    },
  },
};

describe('schemaToType', () => {
  it('maps the schema subset the API uses', () => {
    expect(schemaToType({ type: 'string' })).toBe('string');
    expect(schemaToType({ type: 'integer' })).toBe('number');
    expect(schemaToType({ type: ['string', 'null'] })).toBe('string | null');
    expect(schemaToType({ type: 'string', enum: ['a', 'b'] })).toBe('"a" | "b"');
    expect(schemaToType({ type: 'array', items: { type: 'string', enum: ['a', 'b'] } })).toBe(
      '("a" | "b")[]',
    );
    expect(schemaToType({ $ref: '#/components/schemas/Block' })).toBe('Block');
    expect(schemaToType({ $ref: '#/components/schemas/Whatever' })).toBe('unknown');
    expect(schemaToType({})).toBe('unknown');
    expect(schemaToType(undefined)).toBe('unknown');
  });

  it('writes object types with optional members', () => {
    expect(
      schemaToType({
        type: 'object',
        required: ['a'],
        properties: { a: { type: 'string' }, 'b-c': { type: 'number' } },
      }),
    ).toBe('{ a: string; "b-c"?: number }');
  });
});

describe('generateTypes', () => {
  const out = generateTypes(doc);

  it('writes one interface per content type', () => {
    expect(out).toContain('export interface PostMeta {');
    expect(out).toContain('export interface CaseStudyMeta {');
    expect(out).toContain('export interface EmptyMeta {');
    expect(out).not.toContain('Content_');
  });

  it('marks required fields and drops the null alternative of optional ones', () => {
    expect(out).toContain('  subtitle: string;');
    expect(out).toContain('  rating?: number;');
    expect(out).toContain('  featured?: boolean;');
    expect(out).toContain('  mood?: "calm" | "busy";');
    expect(out).toContain('  related?: number[];');
    expect(out).toContain('  intro?: Block[];');
    expect(out).toContain('  "seo-title"?: string;');
    expect(out).toContain('/** Search title. */');
  });

  it('maps type names to interfaces', () => {
    expect(out).toContain('export interface ContentMeta {');
    expect(out).toContain('  post: PostMeta;');
    expect(out).toContain('  case_study: CaseStudyMeta;');
    expect(out).toContain("import type { Block } from '@nodepress/client';");
  });

  it('handles a document without custom fields', () => {
    const none = generateTypes({ openapi: '3.1.0', info: { title: 't', version: '1' }, paths: {} });
    expect(none).toContain('export type ContentMeta = Record<string, never>;');
  });

  it('cannot break out of a comment', () => {
    const text = generateTypes({
      ...doc,
      components: {
        schemas: {
          ContentMeta_x: {
            type: 'object',
            properties: { a: { type: 'string', description: 'evil */ injected();' } },
          },
        },
      },
    });
    expect(text).not.toContain('*/ injected');
  });
});
