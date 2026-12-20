import { setRequestLocale } from 'next-intl/server';
import { ChatScreen } from '@/components/chat/ChatScreen';
import { loadConfig } from '@/server/config';

export const dynamic = 'force-dynamic';

export default async function OpenChat({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const cfg = loadConfig();
  return <ChatScreen folder={cfg.chatbotFolders.join(', ')} currency={cfg.currency} chatId={id} />;
}
