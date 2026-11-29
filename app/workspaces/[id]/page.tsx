import type { Metadata } from 'next';
import { WorkspaceScreen } from '@/components/workspace/workspace-screens';

export const metadata: Metadata = { title: 'Workspace' };

export default async function WorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <WorkspaceScreen id={id} />;
}
