import type { ReactNode } from 'react';
import { Shell } from '@/components/Shell';

export default async function WorkspaceLayout({ children, params }: { children: ReactNode; params: Promise<{ ws: string }> }) {
  const { ws } = await params;
  return <Shell token={ws}>{children}</Shell>;
}
