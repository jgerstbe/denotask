import { useParams } from '@tanstack/react-router';
import { functionUrl } from '../../api/admin';
import { useAdminConfig } from '../../api/hooks';
import { WorkspaceView } from '../../components/Workspace';
import { useFunctionStorage } from './useFunctionStorage';

export function FunctionWorkspacePage() {
  const { name } = useParams({ from: '/functions/$name' });
  // Remount per function so all editor state resets.
  return <FunctionWorkspace key={name} name={name} />;
}

function FunctionWorkspace({ name }: { name: string }) {
  const storage = useFunctionStorage(name);
  const config = useAdminConfig();
  return (
    <WorkspaceView
      storage={storage}
      name={name}
      kind="task"
      backTo="/functions"
      url={functionUrl(config.data, name)}
    />
  );
}
