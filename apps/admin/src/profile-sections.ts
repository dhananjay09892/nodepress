import type { FunctionComponent } from 'react';

/**
 * A block on the Profile screen. Files named `screens/profile/<Name>.section.tsx` that
 * `export default defineProfileSection({...})` are found by `profile-registry.ts` and shown in
 * `order`, so another task (for example two-factor authentication) adds a section by adding a
 * file, without editing the Profile screen.
 */
export interface ProfileSection {
  id: string;
  /** The section heading (an `h2`). */
  title: string;
  /** Position on the screen: lower comes first; ties sort by title. Default 100. */
  order?: number;
  component: FunctionComponent;
}

export function defineProfileSection(section: ProfileSection): ProfileSection {
  return section;
}

export function sortProfileSections(sections: readonly ProfileSection[]): ProfileSection[] {
  return [...sections].sort(
    (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.title.localeCompare(b.title),
  );
}
