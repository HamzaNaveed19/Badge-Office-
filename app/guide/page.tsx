import type { Metadata } from 'next';
import { Guide } from '@/components/guide/guide';
import { getSessionUser } from '@/lib/db/server';

export const metadata: Metadata = {
  title: 'Guide',
  description: 'Why AI agents need a badge, what goes wrong without one, and how to use Badge Office. With real cases, sourced figures and a worked example.',
};

export default async function GuidePage() {
  const user = await getSessionUser();
  return <Guide signedIn={!!user} />;
}
