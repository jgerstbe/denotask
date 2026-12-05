import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { useSelector } from '@tanstack/react-store';
import { App as AntdApp, ConfigProvider, theme } from 'antd';
import deDE from 'antd/locale/de_DE';
import enUS from 'antd/locale/en_US';
import { useEffect } from 'react';
import { LogConnectionRoot } from './logs/LogConnectionRoot';
import { createAppRouter } from './router';
import { TabRuntimeProvider } from './runtime/TabRuntimeProvider';
import { settingsStore } from './stores/settingsStore';
import { useResolvedTheme } from './theme/useResolvedTheme';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

const router = createAppRouter(queryClient);

export function App() {
  const resolvedTheme = useResolvedTheme();
  const language = useSelector(settingsStore, (s) => s.language);

  useEffect(() => {
    document.documentElement.style.colorScheme = resolvedTheme;
  }, [resolvedTheme]);

  return (
    <ConfigProvider
      locale={language === 'de' ? deDE : enUS}
      theme={{
        algorithm: resolvedTheme === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm,
      }}
    >
      <AntdApp>
        <QueryClientProvider client={queryClient}>
          {/* Tab runtime lives above the router so tab workers survive navigation. */}
          <TabRuntimeProvider>
            {/* Singleton live log stream (/logs), shared by all log views. */}
            <LogConnectionRoot />
            <RouterProvider router={router} />
          </TabRuntimeProvider>
        </QueryClientProvider>
      </AntdApp>
    </ConfigProvider>
  );
}
