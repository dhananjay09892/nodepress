import { describe, expect, it } from 'vitest';
import {
  diffProfile,
  formatTokenDate,
  validatePasswordChange,
  validateProfile,
  validateTokenName,
} from './profile-form.js';
import { defineProfileSection, sortProfileSections } from './profile-sections.js';

const current = { displayName: 'Ann', email: 'ann@example.com' };

describe('diffProfile', () => {
  it('returns nothing when nothing changed, ignoring spaces and email case', () => {
    expect(diffProfile(current, { displayName: ' Ann ', email: ' ANN@example.com ' })).toEqual({});
  });
  it('returns only the changed fields, normalised', () => {
    expect(diffProfile(current, { displayName: 'Ann Lee', email: 'ann@example.com' })).toEqual({
      displayName: 'Ann Lee',
    });
    expect(diffProfile(current, { displayName: 'Ann', email: ' New@Example.com' })).toEqual({
      email: 'new@example.com',
    });
  });
});

describe('validateProfile', () => {
  it('accepts an unchanged profile without a password', () => {
    expect(validateProfile(current, { ...current, currentPassword: '' })).toEqual({});
  });
  it('needs a name and a valid email', () => {
    const errors = validateProfile(current, {
      displayName: ' ',
      email: 'nope',
      currentPassword: '',
    });
    expect(errors.displayName).toBeDefined();
    expect(errors.email).toBeDefined();
  });
  it('needs the current password only when the email changes', () => {
    const changed = { displayName: 'Ann', email: 'b@example.com' };
    expect(
      validateProfile(current, { ...changed, currentPassword: '' }).currentPassword,
    ).toBeDefined();
    expect(validateProfile(current, { ...changed, currentPassword: 'x' })).toEqual({});
    expect(
      validateProfile(current, { displayName: 'Ann B', email: current.email, currentPassword: '' }),
    ).toEqual({});
  });
});

describe('validatePasswordChange', () => {
  const ok = {
    currentPassword: 'old password',
    newPassword: 'new password 1',
    confirmPassword: 'new password 1',
  };
  it('accepts a good change', () => {
    expect(validatePasswordChange(ok)).toEqual({});
  });
  it('asks for the current password', () => {
    expect(validatePasswordChange({ ...ok, currentPassword: '' }).currentPassword).toBeDefined();
  });
  it('refuses short, unchanged and over-long new passwords', () => {
    expect(
      validatePasswordChange({ ...ok, newPassword: 'short', confirmPassword: 'short' }).newPassword,
    ).toMatch(/at least 8/);
    expect(
      validatePasswordChange({
        ...ok,
        newPassword: 'old password',
        confirmPassword: 'old password',
      }).newPassword,
    ).toMatch(/different/);
    const long = 'a'.repeat(1025);
    expect(
      validatePasswordChange({ ...ok, newPassword: long, confirmPassword: long }).newPassword,
    ).toMatch(/at most 1024/);
  });
  it('requires the confirmation to match', () => {
    expect(
      validatePasswordChange({ ...ok, confirmPassword: 'other' }).confirmPassword,
    ).toBeDefined();
  });
});

describe('validateTokenName', () => {
  it('accepts 1 to 100 characters after trimming', () => {
    expect(validateTokenName(' deploy ')).toBeNull();
    expect(validateTokenName('a'.repeat(100))).toBeNull();
  });
  it('refuses empty and over-long names', () => {
    expect(validateTokenName('   ')).not.toBeNull();
    expect(validateTokenName('a'.repeat(101))).not.toBeNull();
  });
});

describe('formatTokenDate', () => {
  it('shows Never for null, a UTC date otherwise, Unknown for junk', () => {
    expect(formatTokenDate(null)).toBe('Never');
    expect(formatTokenDate('2026-03-04T05:06:07.000Z')).toBe('2026-03-04 05:06 UTC');
    expect(formatTokenDate('junk')).toBe('Unknown');
  });
});

describe('profile sections', () => {
  const make = (id: string, title: string, order?: number) =>
    defineProfileSection({
      id,
      title,
      ...(order === undefined ? {} : { order }),
      component: () => null,
    });
  it('sorts by order, then title, without changing the input', () => {
    const input = [make('b', 'Beta'), make('c', 'Charlie', 5), make('a', 'Alpha')];
    expect(sortProfileSections(input).map((s) => s.id)).toEqual(['c', 'a', 'b']);
    expect(input.map((s) => s.id)).toEqual(['b', 'c', 'a']);
  });
});
