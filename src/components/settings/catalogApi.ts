export type ReportRow = { id: string; name: string; folder: string; format: string; supported: boolean; added: boolean; enabled: boolean; notes: string };
export type SkillRow = { slug: string; name: string; whenToUse: string; instructions: string; reportIds: string[]; enabled: boolean };
export type CatalogView = { reports: ReportRow[]; skills: SkillRow[]; records: { objects: Record<string, { fields: string[] }> } };

export const id15 = (id: string) => id.slice(0, 15);

export type CatalogResult = { view: CatalogView } | { code: string };

/** Sends a request; returns the new catalog view, or the error code from the reply. */
export async function catalogCall(url: string, method: string, body?: unknown): Promise<CatalogResult> {
  try {
    const res = await fetch(url, {
      method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (res.ok) return { view: (await res.json()) as CatalogView };
    return { code: ((await res.json().catch(() => null)) as { code?: string } | null)?.code ?? 'OTHER' };
  } catch {
    return { code: 'OTHER' };
  }
}
