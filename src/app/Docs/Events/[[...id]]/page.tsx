import { Metadata } from 'next';
import { buildDocPageMetadata, loadDocPage } from '@/lib/doc-pages';
import { fixID } from '@/lib/util';
import { DocPageLayout } from '@/components/DocPageLayout';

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
  return buildDocPageMetadata('Events', id, 'Events');
}

export default async function EventsPage({ params }: PageProps) {
  const { id: idParts } = await params;
  const id = fixID(idParts ? idParts.join('/') : null);
  const { model, restUrl } = await loadDocPage('Events', id || null);

  return (
    <DocPageLayout
      title="DenizenM Events"
      description={
        <>
          Events listen to things happening on your server and respond through <code>world</code> script containers.{' '}
          Learn more in <a href="https://guide.denizenscript.com/" target="_blank" rel="noreferrer">The Beginner&apos;s Guide</a>.
        </>
      }
      searchPlaceholder="Search Events..."
      itemPlural="events"
      basePath="/Docs/Events"
      model={model}
      restUrl={restUrl}
    />
  );
}
