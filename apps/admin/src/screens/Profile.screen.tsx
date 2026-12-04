import { PROFILE_SECTIONS } from '../profile-registry.js';
import { defineScreen } from '../screen-types.js';

function Profile() {
  return (
    <div className="space-y-6 p-6">
      <h1 className="text-2xl font-semibold text-slate-900">Profile</h1>
      {PROFILE_SECTIONS.map((section) => (
        <section
          key={section.id}
          aria-labelledby={`profile-${section.id}`}
          className="space-y-3 rounded bg-white p-4 shadow"
        >
          <h2 id={`profile-${section.id}`} className="text-lg font-semibold text-slate-900">
            {section.title}
          </h2>
          <section.component />
        </section>
      ))}
    </div>
  );
}

export default defineScreen({
  id: 'profile',
  path: '/profile',
  label: 'Profile',
  order: 90,
  component: Profile,
  // Every signed-in user has a profile.
  available: async () => true,
});
