import { sortProfileSections, type ProfileSection } from './profile-sections.js';

// Every `screens/profile/*.section.tsx` registers itself; Vite resolves the glob at build time.
const modules = import.meta.glob<{ default: ProfileSection }>('./screens/profile/*.section.tsx', {
  eager: true,
});

export const PROFILE_SECTIONS: ProfileSection[] = sortProfileSections(
  Object.values(modules).map((m) => m.default),
);
