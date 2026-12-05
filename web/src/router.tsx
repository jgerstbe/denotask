import type { QueryClient } from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
} from '@tanstack/react-router';
import { AppLayout } from './layout/AppLayout';
import { FunctionsPage } from './pages/functions/FunctionsPage';
import { FunctionWorkspacePage } from './pages/functions/FunctionWorkspacePage';
import { LogsPage } from './pages/LogsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ProxyPage } from './pages/proxy/ProxyPage';
import { SettingsPage } from './pages/SettingsPage';
import { TabsPage } from './pages/tabs/TabsPage';
import { TabWorkspacePage } from './pages/tabs/TabWorkspacePage';

export interface RouterContext {
  queryClient: QueryClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: AppLayout,
  notFoundComponent: NotFoundPage,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/functions' });
  },
});

const functionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/functions',
  component: FunctionsPage,
});

const functionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/functions/$name',
  component: FunctionWorkspacePage,
});

const tabsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/tabs',
  component: TabsPage,
});

const tabRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/tabs/$name',
  component: TabWorkspacePage,
});

const proxyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/proxy',
  component: ProxyPage,
});

const logsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/logs',
  component: LogsPage,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: SettingsPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  functionsRoute,
  functionRoute,
  tabsRoute,
  tabRoute,
  proxyRoute,
  logsRoute,
  settingsRoute,
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: 'intent',
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
