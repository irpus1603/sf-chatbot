import { setRequestLocale } from 'next-intl/server';
import { ChatScreen } from '@/components/chat/ChatScreen';
import { loadConfig } from '@/server/config';

export const dynamic = 'force-dynamic';

export default async function Home({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const cfg = loadConfig();
  // Only the folder name and currency code reach the browser, never the rest of the config.
  return <ChatScreen folder={cfg.chatbotFolders.join(', ')} currency={cfg.currency} />;
}
