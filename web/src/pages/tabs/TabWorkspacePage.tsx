import { useParams } from '@tanstack/react-router';
import { Alert } from 'antd';
import { useTranslation } from 'react-i18next';
import { functionUrl } from '../../api/admin';
import { useAdminConfig } from '../../api/hooks';
import { WorkspaceView } from '../../components/Workspace';
import { useProjects } from '../../projects/hooks';
import { useTabState } from '../../runtime/useTabState';
import { AutostartSwitch, TabStartStopButton } from './TabControls';
import { TabStatusTag } from './TabStatusTag';
import { useTabErrorText } from './useTabErrorText';
import { useProjectStorage } from './useProjectStorage';

export function TabWorkspacePage() {
  const { name } = useParams({ from: '/tabs/$name' });
  // Remount per project so all editor state resets.
  return <TabWorkspace key={name} name={name} />;
}

function TabWorkspace({ name }: { name: string }) {
  const { t } = useTranslation();
  const storage = useProjectStorage(name);
  const config = useAdminConfig();
  const projects = useProjects();
  const state = useTabState(name);
  const errorText = useTabErrorText();
  const project = projects.data?.find((p) => p.name === name);

  return (
    <WorkspaceView
      storage={storage}
      name={name}
      kind="tab"
      backTo="/tabs"
      url={functionUrl(config.data, name)}
      tags={<TabStatusTag state={state} />}
      actions={
        project && (
          <>
            <AutostartSwitch name={name} autostart={project.autostart} withLabel />
            <TabStartStopButton name={name} />
          </>
        )
      }
      banner={
        state.error ? (
          <Alert
            type={state.status === 'error' ? 'error' : 'warning'}
            showIcon
            title={
              state.status === 'running'
                ? t('tabs.reloadFailed')
                : state.status === 'connecting'
                  ? state.error.code === 'nameBusy'
                    ? t('tabs.waitingForName')
                    : t('tabs.reconnecting')
                  : t('tabs.notRunning')
            }
            description={
              <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12 }}>
                {errorText(state.error)}
              </pre>
            }
          />
        ) : null
      }
    />
  );
}
