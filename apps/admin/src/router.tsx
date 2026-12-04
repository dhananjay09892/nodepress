import type { QueryClient } from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from '@tanstack/react-router';
import { Shell } from './screens/Shell.js';
import { Dashboard } from './screens/Dashboard.js';
import { ForgotPasswordScreen } from './screens/ForgotPassword.js';
import { LoginScreen } from './screens/Login.js';
import { ResetPasswordScreen } from './screens/ResetPassword.js';
import { ComingSoon } from './screens/ComingSoon.js';
import { ContentList } from './screens/ContentList.js';
import { MediaLibrary } from './screens/MediaLibrary.js';
import { Users } from './screens/Users.js';
import { Settings } from './screens/Settings.js';
import { Menus } from './screens/Menus.js';
import { Plugins } from './screens/Plugins.js';
import { Widgets } from './screens/Widgets.js';
import { SCREENS } from './screen-registry.js';
import { Customize } from './screens/Customize.js';
import { ExtensionPage } from './screens/ExtensionPage.js';
import { EditorPreview } from './screens/EditorPreview.js';
import { PostEdit } from './screens/PostEdit.js';
import { NAV_ITEMS } from './nav.js';
import { sessionQuery } from './session.js';

export interface RouterContext {
  queryClient: QueryClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({ component: Outlet });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  beforeLoad: async ({ context }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery);
    if (session) throw redirect({ to: '/' });
  },
  component: LoginScreen,
});

// The reset screens are for people who cannot sign in, so they need no session.
const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/forgot-password',
  component: ForgotPasswordScreen,
});

const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset-password',
  component: ResetPasswordScreen,
});

// Every screen except the login lives under this layout, which requires a session.
const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'shell',
  beforeLoad: async ({ context }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery);
    if (!session) throw redirect({ to: '/login' });
  },
  component: Shell,
});

const dashboardRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/',
  component: Dashboard,
});

// Screens that exist; every other sidebar section is still a placeholder.
const contentScreens: Record<string, { type: string; title: string }> = {
  '/posts': { type: 'post', title: 'Posts' },
  '/pages': { type: 'page', title: 'Pages' },
};

const sectionRoutes = NAV_ITEMS.map((item) => {
  const screen = contentScreens[item.to];
  return createRoute({
    getParentRoute: () => shellRoute,
    path: item.to,
    component: screen
      ? () => <ContentList type={screen.type} title={screen.title} />
      : item.to === '/media'
        ? MediaLibrary
        : item.to === '/users'
          ? Users
          : item.to === '/settings'
            ? () => <Settings section="general" />
            : () => <ComingSoon title={item.label} />,
  });
});

// The edit screens. `/posts/new` is static, so it wins over `/posts/$id`. The four routes are
// written out so the router can type-check every link and parameter.
const postNewRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/posts/new',
  component: () => <PostEdit type="post" noun="Post" />,
});
const postEditRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/posts/$id',
  component: () => <PostEdit type="post" noun="Post" />,
});
const pageNewRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/pages/new',
  component: () => <PostEdit type="page" noun="Page" />,
});
const pageEditRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/pages/$id',
  component: () => <PostEdit type="page" noun="Page" />,
});

const settingsReadingRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/settings/reading',
  component: () => <Settings section="reading" />,
});
const settingsPermalinksRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/settings/permalinks',
  component: () => <Settings section="permalinks" />,
});

const menusRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/menus',
  component: Menus,
});

const pluginsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/plugins',
  component: Plugins,
});

const widgetsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/widgets',
  component: Widgets,
});

const customizeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/customize',
  component: Customize,
});

// Pages added by plugins; the sidebar links to them from the menu items plugins declare.
const extensionPageRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/extensions/$plugin/$page',
  component: ExtensionPage,
});

// Temporary, unlinked route for trying the block editor on its own (nothing is saved).
const editorPreviewRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/editor-preview',
  component: EditorPreview,
});

// Screens that register themselves in `screens/*.screen.tsx` (see screen-types.ts).
const registeredRoutes = SCREENS.map((screen) =>
  createRoute({
    getParentRoute: () => shellRoute,
    path: screen.path,
    component: screen.component,
  }),
);

const routeTree = rootRoute.addChildren([
  loginRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  shellRoute.addChildren([
    dashboardRoute,
    ...sectionRoutes,
    postNewRoute,
    postEditRoute,
    pageNewRoute,
    pageEditRoute,
    settingsReadingRoute,
    settingsPermalinksRoute,
    menusRoute,
    widgetsRoute,
    pluginsRoute,
    customizeRoute,
    ...registeredRoutes,
    extensionPageRoute,
    editorPreviewRoute,
  ]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    basepath: '/admin',
    context: { queryClient },
    defaultNotFoundComponent: () => <ComingSoon title="Page not found" />,
  });
}
