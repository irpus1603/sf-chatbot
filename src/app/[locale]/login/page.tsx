import { setRequestLocale } from 'next-intl/server';
import { Ambient } from '@/components/shell/Ambient';
import { LocaleSwitch } from '@/components/shell/LocaleSwitch';
import { LoginCard } from '@/components/shell/LoginCard';
import { ThemeToggle } from '@/components/shell/ThemeToggle';

export default async function LoginPage({ params, searchParams }: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { locale } = await params;
  const { error } = await searchParams;
  setRequestLocale(locale);
  return (
    <main className="app-glass">
      <Ambient />
      <div className="g-auth">
        <div className="g-auth__col">
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <LocaleSwitch />
            <ThemeToggle />
          </div>
          <LoginCard error={typeof error === 'string' ? error : undefined} />
        </div>
      </div>
    </main>
  );
}
