import type { Metadata } from 'next';
import { RegistryScreen } from '@/components/registry/registry-screen';

export const metadata: Metadata = { title: 'Your badges' };

export default function RegistryPage() {
  return <RegistryScreen />;
}
