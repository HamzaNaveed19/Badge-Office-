import type { Metadata } from 'next';
import { Guide } from '@/components/guide/guide';

export const metadata: Metadata = {
  title: 'Guide',
  description: 'Why AI agents need a badge, what goes wrong without one, and how to use Badge Office. With real cases, sourced figures and a worked example.',
};

export default function GuidePage() {
  return <Guide />;
}
