// Reads the step order of an approval process via the Metadata API (SOAP readMetadata), as the signed-in user.
// Only <approvalStep> name, label and the presence of entryCriteria are kept; the XML is never returned or logged.
import { AppError, type UserCtx } from '../src/server/types';
import { scrubText } from './policy';

export type PlannedStep = { name: string; label: string; conditional: boolean };

export const FULL_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,79}\.[A-Za-z][A-Za-z0-9_]{0,79}$/;
const MAX_LEN = 120;

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

function clean(raw: string): string {
  return scrubText(unescapeXml(raw.trim())).slice(0, MAX_LEN);
}

// Walks the children of one <approvalStep> and keeps only direct leaf children (name, label).
// Nested containers (approvalActions, assignedApprover, entryCriteria, ...) are skipped whole, so their
// inner <name> values never reach the result.
function parseStep(block: string): PlannedStep {
  const leaves: Record<string, string> = {};
  let conditional = false;
  const re = /<(\/?)([A-Za-z][\w.:-]*)([^>]*?)(\/?)>|([^<]+)/g;
  let depth = 0;
  let current = '';
  let m: RegExpExecArray | null;
  while ((m = re.exec(block))) {
    if (m[5] !== undefined) {
      if (depth === 1) leaves[current] = (leaves[current] ?? '') + m[5];
      continue;
    }
    const [, closing, tagName, , selfClose] = m;
    if (closing) {
      depth--;
    } else if (selfClose) {
      if (depth === 0 && tagName === 'entryCriteria') conditional = true;
    } else {
      if (depth === 0) {
        current = tagName;
        if (tagName === 'entryCriteria') conditional = true;
      }
      depth++;
    }
  }
  return { name: clean(leaves.name ?? ''), label: clean(leaves.label ?? ''), conditional };
}

export function parseApprovalSteps(xml: string): PlannedStep[] {
  const out: PlannedStep[] = [];
  const re = /<approvalStep>([\s\S]*?)<\/approvalStep>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(parseStep(m[1]));
  return out;
}

function envelope(token: string, fullName: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://soap.sforce.com/2006/04/metadata">' +
    `<soapenv:Header><m:SessionHeader><m:sessionId>${token.replace(/[<>&]/g, '')}</m:sessionId></m:SessionHeader></soapenv:Header>` +
    `<soapenv:Body><m:readMetadata><m:type>ApprovalProcess</m:type><m:fullNames>${fullName}</m:fullNames></m:readMetadata></soapenv:Body>` +
    '</soapenv:Envelope>'
  );
}

export async function readApprovalSteps(
  ctx: UserCtx,
  apiVersion: string,
  fullName: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 10000,
): Promise<PlannedStep[] | 'refused'> {
  if (!FULL_NAME_RE.test(fullName)) throw new AppError('INVALID_TOOL_INPUT', 'invalid process name');
  const version = apiVersion.replace(/^v/i, '');
  if (!/^\d{1,3}\.\d$/.test(version)) throw new AppError('INVALID_TOOL_INPUT', 'invalid api version');
  const url = `${ctx.instanceUrl.replace(/\/+$/, '')}/services/Soap/m/${version}`;
  let res: Response;
  let text: string;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml', SOAPAction: '""' },
      body: envelope(ctx.accessToken, fullName),
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch {
    throw new AppError('SF_UNAVAILABLE', 'metadata request failed');
  }
  if (res.status === 401 || /<faultcode>[^<]*INVALID_SESSION_ID/.test(text)) {
    throw new AppError('SESSION_EXPIRED', 'session expired');
  }
  if (res.status !== 200 || /<faultcode>/.test(text)) return 'refused';
  const steps = parseApprovalSteps(text);
  return steps.length ? steps : 'refused';
}
