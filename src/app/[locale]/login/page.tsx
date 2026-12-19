import { setRequestLocale } from 'next-intl/server';
import { Ambient } from '@/components/shell/Ambient';
import { LocaleSwitch } from '@/components/shell/LocaleSwitch';
import { LoginCard } from '@/components/shell/LoginCard';
import { ThemeToggle } from '@/components/shell/ThemeToggle';

export default async function LoginPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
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
          <LoginCard />
        </div>
      </div>
    </main>
  );
}
