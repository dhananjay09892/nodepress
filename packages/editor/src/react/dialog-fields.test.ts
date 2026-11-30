import { describe, expect, it } from 'vitest';
import { cleanValues, validateField, validateFields, type DialogField } from './dialog-fields.js';

const link: DialogField = { name: 'href', label: 'Link address', kind: 'link' };
const web: DialogField = { name: 'url', label: 'Embed address', kind: 'web', required: true };
const alt: DialogField = { name: 'alt', label: 'Alt text' };

describe('validateField', () => {
  it.each([
    'https://example.com/a',
    'http://example.com',
    'mailto:a@b.co',
    'tel:+4912345',
    '/about',
    '#top',
  ])('accepts the link %s', (value) => {
    expect(validateField(link, value)).toBeUndefined();
  });

  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,x',
    '//evil.example',
    'example.com',
    'ftp://x.y',
  ])('refuses the link %s', (value) => {
    expect(validateField(link, value)).toMatch(/Link address must start with/);
  });

  it('lets an optional field stay empty and requires a required one', () => {
    expect(validateField(link, '   ')).toBeUndefined();
    expect(validateField(alt, '')).toBeUndefined();
    expect(validateField(web, '  ')).toBe('Embed address is required.');
  });

  it('web fields take only http and https', () => {
    expect(validateField(web, 'https://video.example/watch?v=1')).toBeUndefined();
    expect(validateField(web, 'mailto:a@b.co')).toMatch(/must start with https/);
    expect(validateField(web, '/relative')).toMatch(/must start with https/);
  });

  it('rejects addresses with spaces', () => {
    expect(validateField(link, 'https://example.com/a b')).toBeDefined();
  });
});

describe('validateFields and cleanValues', () => {
  it('collects the errors by field name', () => {
    expect(validateFields([web, alt], { url: 'nope', alt: 'x' })).toEqual({
      url: 'Embed address must start with https:// or http://.',
    });
    expect(validateFields([web, alt], { url: 'https://a.b' })).toEqual({});
  });

  it('trims values and fills in missing ones', () => {
    expect(cleanValues([web, alt], { url: ' https://a.b ' })).toEqual({
      url: 'https://a.b',
      alt: '',
    });
  });
});
