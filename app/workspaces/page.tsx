import type { Metadata } from 'next';
import { WorkspacesScreen } from '@/components/workspace/workspace-screens';

export const metadata: Metadata = { title: 'Workspaces' };

export default function WorkspacesPage() {
  return <WorkspacesScreen />;
}
