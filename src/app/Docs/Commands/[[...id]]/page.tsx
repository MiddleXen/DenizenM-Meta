import { Metadata } from 'next';
import { buildDocPageMetadata, loadDocPage } from '@/lib/doc-pages';
import { fixID } from '@/lib/util';
import { defaultGuideUrl } from '@/lib/companion-url';
import { DocPageLayout } from '@/components/DocPageLayout';
import { GuideLink } from '@/components/GuideLink';

export const revalidate = 300;

export function generateStaticParams() {
  return [{ id: [] }];
}

interface PageProps {
  params: Promise<{ id?: string[] }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id: idParts } = await params;
  const id = fixID(idParts ? idParts.join('/') : null);
  return buildDocPageMetadata('Commands', id, 'Commands');
}

export default async function CommandsPage({ params }: PageProps) {
  const { id: idParts } = await params;
  const id = fixID(idParts ? idParts.join('/') : null);
  const { model, restUrl } = await loadDocPage('Commands', id || null);

  return (
    <DocPageLayout
      title="DenizenM Commands"
      description={
        <>
          Commands are always written with a <code>-</code> before them, and are the core component of any script — the primary way to cause things to happen.{' '}
          Learn more in <GuideLink defaultBaseUrl={defaultGuideUrl()}>The Beginner&apos;s Guide</GuideLink>.
        </>
      }
      searchPlaceholder="Search Commands..."
      itemPlural="commands"
      basePath="/Docs/Commands"
      model={model}
      restUrl={restUrl}
    />
  );
}
