import { describe, it, expect, vi } from 'vitest';
import { parseApprovalSteps, readApprovalSteps } from './metadataRead';

const XML = `<soapenv:Envelope><soapenv:Body><readMetadataResponse><result><records xsi:type="ApprovalProcess">
<active>true</active><label>Proc</label>
<approvalStep><allowDelegate>false</allowDelegate><approvalActions><action><name>Alert_X</name><type>Alert</type></action></approvalActions><assignedApprover><approver><name>bob.user</name><type>user</type></approver><whenMultipleApprovers>FirstResponse</whenMultipleApprovers></assignedApprover><label>Manager &amp; Finance</label><name>Step_1</name></approvalStep>
<approvalStep><entryCriteria><criteriaItems><field>Quote.X</field></criteriaItems></entryCriteria><label>Director</label><name>Step_2</name></approvalStep>
<approvalStep><label>CEO</label><name>Step_3</name></approvalStep>
</records></result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;
const ctx = { userId: 'u', instanceUrl: 'https://x.my.salesforce.com', accessToken: 'TOK123' };
const resp = (body: string, status = 200) => Promise.resolve(new Response(body, { status }));
const fault = (code: string) => `<soapenv:Envelope><soapenv:Body><soapenv:Fault><faultcode>${code}</faultcode><faultstring>secret</faultstring></soapenv:Fault></soapenv:Body></soapenv:Envelope>`;

describe('parseApprovalSteps', () => {
  it('keeps order, conditional flag, unescapes', () => {
    expect(parseApprovalSteps(XML)).toEqual([
      { name: 'Step_1', label: 'Manager & Finance', conditional: false },
      { name: 'Step_2', label: 'Director', conditional: true },
      { name: 'Step_3', label: 'CEO', conditional: false },
    ]);
  });
  it('never leaks nested names', () => {
    const j = JSON.stringify(parseApprovalSteps(XML));
    expect(j).not.toContain('bob.user');
    expect(j).not.toContain('Alert_X');
  });
  it('cuts to 120 chars and scrubs', () => {
    const x = `<approvalStep><label>${'a'.repeat(200)} bob@x.com</label><name>N</name></approvalStep>`;
    expect(parseApprovalSteps(x)[0].label.length).toBeLessThanOrEqual(120);
    const y = `<approvalStep><label>bob@x.com</label><name>N</name></approvalStep>`;
    expect(parseApprovalSteps(y)[0].label).not.toContain('bob@x.com');
  });
});

describe('readApprovalSteps', () => {
  it('parses a 200 response; token only in sessionId; url version', async () => {
    const f = vi.fn((_u: any, _i: any) => resp(XML));
    const r = await readApprovalSteps(ctx, 'v62.0', 'Quote.Foo', f as any);
    expect(r).toHaveLength(3);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://x.my.salesforce.com/services/Soap/m/62.0');
    expect(init.method).toBe('POST');
    expect(init.headers.SOAPAction).toBe('""');
    const body = String(init.body);
    expect(body.split('TOK123').length - 1).toBe(1);
    expect(body).toContain('<m:sessionId>TOK123</m:sessionId>');
    expect(body).toContain('<m:fullNames>Quote.Foo</m:fullNames>');
  });
  it('refused result carries no xml', async () => {
    const r = await readApprovalSteps(ctx, 'v62.0', 'Quote.Foo', (() => resp(fault('sf:INSUFFICIENT_ACCESS'))) as any);
    expect(JSON.stringify(r)).not.toMatch(/secret|<faultstring/);
  });
  it('refused on other fault, non-200 and no steps', async () => {
    expect(await readApprovalSteps(ctx, 'v62.0', 'Quote.Foo', (() => resp(fault('sf:INSUFFICIENT_ACCESS'), 500)) as any)).toBe('refused');
    expect(await readApprovalSteps(ctx, 'v62.0', 'Quote.Foo', (() => resp(fault('sf:INSUFFICIENT_ACCESS'))) as any)).toBe('refused');
    expect(await readApprovalSteps(ctx, 'v62.0', 'Quote.Foo', (() => resp('<a/>', 403)) as any)).toBe('refused');
    expect(await readApprovalSteps(ctx, 'v62.0', 'Quote.Foo', (() => resp('<a/>')) as any)).toBe('refused');
  });
  it('SESSION_EXPIRED on invalid session or 401', async () => {
    const err = await readApprovalSteps(ctx, 'v62.0', 'Quote.Foo', (() => resp(fault('sf:INVALID_SESSION_ID'), 500)) as any).catch((e) => e);
    expect(err).toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(err.message).not.toMatch(/secret|TOK123|<faultstring|<soapenv/);
    await expect(readApprovalSteps(ctx, 'v62.0', 'Quote.Foo', (() => resp('x', 401)) as any)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });
  it('SF_UNAVAILABLE on fetch rejection', async () => {
    const err = await readApprovalSteps(ctx, 'v62.0', 'Quote.Foo', (() => Promise.reject(new Error('boom TOK123'))) as any).catch((e) => e);
    expect(err).toMatchObject({ code: 'SF_UNAVAILABLE' });
    expect(err.message).not.toMatch(/secret|TOK123|<faultstring|<soapenv/);
  });
  it('rejects bad fullName before fetch', async () => {
    const f = vi.fn();
    await expect(readApprovalSteps(ctx, 'v62.0', "Quote.Foo'bar", f as any)).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(f).not.toHaveBeenCalled();
  });
});
