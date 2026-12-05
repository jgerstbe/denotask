import {
  ApiOutlined,
  CloudServerOutlined,
  FileTextOutlined,
  MoonOutlined,
  SettingOutlined,
  SunOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { useSelector } from '@tanstack/react-store';
import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import {
  Badge,
  Button,
  Layout,
  Menu,
  Segmented,
  Space,
  Tooltip,
  Typography,
  theme as antdTheme,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LogConnectionIndicator } from '../components/LogViewer';
import { useRunningProxyCount } from '../proxy/hooks';
import { useRunningTabCount } from '../runtime/useTabState';
import { settingsStore, updateSettings, type Language } from '../stores/settingsStore';
import { useResolvedTheme } from '../theme/useResolvedTheme';

const NAV = [
  { key: '/functions', icon: <CloudServerOutlined />, label: 'nav.functions' },
  { key: '/tabs', icon: <ApiOutlined />, label: 'nav.tabs' },
  { key: '/proxy', icon: <SwapOutlined />, label: 'nav.proxy' },
  { key: '/logs', icon: <FileTextOutlined />, label: 'nav.logs' },
  { key: '/settings', icon: <SettingOutlined />, label: 'nav.settings' },
] as const;

export function AppLayout() {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const resolvedTheme = useResolvedTheme();
  const language = useSelector(settingsStore, (s) => s.language);
  const { token } = antdTheme.useToken();
  const runningTabs = useRunningTabCount();
  const runningProxies = useRunningProxyCount();
  const running: Partial<Record<(typeof NAV)[number]['key'], { count: number; hint: string }>> = {
    '/tabs': { count: runningTabs, hint: 'tabs.runningCount' },
    '/proxy': { count: runningProxies, hint: 'proxy.runningCount' },
  };

  const selected = NAV.find((n) => pathname === n.key || pathname.startsWith(`${n.key}/`))?.key;

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Layout.Sider
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        theme={resolvedTheme}
        style={{ borderInlineEnd: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div style={{ padding: '16px 24px', whiteSpace: 'nowrap', overflow: 'hidden' }}>
          <Typography.Text strong style={{ fontSize: 18 }}>
            {collapsed ? 'dt' : t('app.title')}
          </Typography.Text>
        </div>
        <Menu
          mode="inline"
          theme={resolvedTheme}
          selectedKeys={selected ? [selected] : []}
          items={NAV.map((n) => {
            const count = running[n.key]?.count ?? 0;
            return {
              key: n.key,
              icon:
                collapsed && count > 0 ? (
                  <Badge dot color={token.colorSuccess} offset={[2, 2]}>
                    {n.icon}
                  </Badge>
                ) : (
                  n.icon
                ),
              label: (
                <Link to={n.key}>
                  {count > 0 ? (
                    <Space size={6}>
                      {t(n.label)}
                      <Tooltip title={t(running[n.key]!.hint, { count })}>
                        <Badge count={count} size="small" color={token.colorSuccess} />
                      </Tooltip>
                    </Space>
                  ) : (
                    t(n.label)
                  )}
                </Link>
              ),
            };
          })}
        />
      </Layout.Sider>
      <Layout>
        <Layout.Header
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            alignItems: 'center',
            gap: 12,
            paddingInline: 24,
            background: token.colorBgContainer,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <LogConnectionIndicator />
          <Segmented<Language>
            size="small"
            value={language}
            options={[
              { label: 'EN', value: 'en' },
              { label: 'DE', value: 'de' },
            ]}
            onChange={(value) => updateSettings({ language: value })}
          />
          <Tooltip title={t('theme.toggle')}>
            <Button
              type="text"
              aria-label={t('theme.toggle')}
              icon={resolvedTheme === 'dark' ? <SunOutlined /> : <MoonOutlined />}
              onClick={() => updateSettings({ theme: resolvedTheme === 'dark' ? 'light' : 'dark' })}
            />
          </Tooltip>
        </Layout.Header>
        <Layout.Content style={{ padding: 24 }}>
          <Outlet />
        </Layout.Content>
      </Layout>
    </Layout>
  );
}
