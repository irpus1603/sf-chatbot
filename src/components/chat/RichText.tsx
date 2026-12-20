import { Fragment, type ReactNode } from 'react';

/* A small, safe Markdown subset for chat text. It builds React elements only (no HTML is ever parsed),
   so anything it does not understand stays plain text. Links are http(s) only. */

const SAFE_URL = /^https?:\/\/[^\s<>"]+$/i;
const isSafe = (u: string) => SAFE_URL.test(u);

// One alternation, tried left to right at each position: code, [text](url), **bold**, *italic*, _italic_, bare URL.
const INLINE = new RegExp(
  [
    '`([^`\\n]+)`',
    '\\[([^\\]\\n]+)\\]\\(([^()\\s]*(?:\\([^()\\s]*\\)[^()\\s]*)*)\\)',
    '\\*\\*(?=\\S)([^\\n]+?)(?<=\\S)\\*\\*',
    '\\*(?=[^\\s*])([^*\\n]+?)(?<=[^\\s*])\\*',
    '(?<![\\p{L}\\p{N}_])_(?=[^\\s_])([^_\\n]+?)(?<=[^\\s_])_(?![\\p{L}\\p{N}_])',
    '(https?:\\/\\/[^\\s<>"]+)',
  ].join('|'),
  'ui',
);

const TRAILING = /[.,;:!?)\]'"]+$/;

function link(href: string, children: ReactNode, key: string) {
  return <a key={key} className="c-rt__link" href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

function inline(text: string, keyPrefix: string, inLink = false): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let n = 0;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) { out.push(rest); break; }
    if (m.index > 0) out.push(rest.slice(0, m.index));
    const key = `${keyPrefix}-${n++}`;
    let consumed = m[0].length;
    if (m[1] !== undefined) out.push(<code key={key}>{m[1]}</code>);
    else if (m[2] !== undefined) {
      if (!inLink && isSafe(m[3])) out.push(link(m[3], inline(m[2], key, true), key));
      else out.push(...inline(m[2], key, true));
    } else if (m[4] !== undefined) out.push(<strong key={key}>{inline(m[4], key, inLink)}</strong>);
    else if (m[5] !== undefined) out.push(<em key={key}>{inline(m[5], key, inLink)}</em>);
    else if (m[6] !== undefined) out.push(<em key={key}>{inline(m[6], key, inLink)}</em>);
    else {
      const url = m[7].replace(TRAILING, '');
      consumed = url.length;
      if (!inLink && isSafe(url)) out.push(link(url, url, key));
      else out.push(url);
    }
    rest = rest.slice(m.index + consumed);
  }
  return out;
}

const BULLET = /^\s*(?:[-*•])\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,3}\s+(.*)$/;
const headingText = (s: string) => s.trimEnd().replace(/#+$/, '').trimEnd();

function lines(ls: string[], key: string): ReactNode[] {
  const out: ReactNode[] = [];
  ls.forEach((l, i) => {
    if (i > 0) out.push(<br key={`${key}-br${i}`} />);
    out.push(<Fragment key={`${key}-l${i}`}>{inline(l, `${key}-${i}`)}</Fragment>);
  });
  return out;
}

export function RichText({ text, className = 'c-rt' }: { text: string; className?: string }) {
  const blocks = text.replace(/\r\n?/g, '\n').trim().split(/\n{2,}/);
  const nodes: ReactNode[] = [];
  blocks.forEach((block, bi) => {
    const ls = block.split('\n');
    let i = 0;
    let para: string[] = [];
    const flush = () => {
      if (para.length) nodes.push(<p key={`p${bi}-${i}`} className="c-rt__p">{lines(para, `p${bi}-${i}`)}</p>);
      para = [];
    };
    while (i < ls.length) {
      const line = ls[i];
      const h = HEADING.exec(line);
      const isBullet = BULLET.test(line);
      const isNum = NUMBERED.test(line);
      if (h) {
        flush();
        nodes.push(<p key={`h${bi}-${i}`} className="c-rt__p c-rt__h">{inline(headingText(h[1]), `h${bi}-${i}`)}</p>);
        i++;
      } else if (isBullet || isNum) {
        flush();
        const re = isBullet ? BULLET : NUMBERED;
        const first = isNum ? Number(/\d+/.exec(line)![0]) : 1;
        const items: string[] = [];
        const start = i;
        while (i < ls.length && re.test(ls[i])) { items.push(re.exec(ls[i])![1]); i++; }
        const lis = items.map((it, k) => <li key={k}>{inline(it, `li${bi}-${start}-${k}`)}</li>);
        nodes.push(isBullet
          ? <ul key={`l${bi}-${start}`} className="c-rt__list">{lis}</ul>
          : <ol key={`l${bi}-${start}`} start={first} className="c-rt__list">{lis}</ol>);
      } else {
        para.push(line);
        i++;
      }
    }
    flush();
  });
  return <div className={className}>{nodes}</div>;
}
