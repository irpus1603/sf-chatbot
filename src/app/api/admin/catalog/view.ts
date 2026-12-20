import type { Config } from '@/server/config';
import type { StoredTokens } from '@/server/auth/tokenStore';
import { readCatalog } from '@/server/catalog/store';
import { withRefresh } from '@/server/sf/cli';
import { listReportsForAdmin } from '@/server/sf/reports';

export async function catalogView(cfg: Config, tokens: StoredTokens) {
  const all = await withRefresh(cfg, tokens, (ctx) => listReportsForAdmin(cfg, ctx));
  const catalog = await readCatalog(cfg);
  return {
    reports: all.map((r) => ({
      id: r.id, name: r.name, folder: r.folder, format: r.format, supported: r.supported,
      added: r.added, enabled: r.enabled, notes: r.notes,
    })),
    skills: Object.entries(catalog.skills).map(([slug, s]) => ({ slug, ...s })),
    records: catalog.records,
  };
}
