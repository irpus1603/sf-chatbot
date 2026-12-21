// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { RichText } from './RichText';

afterEach(cleanup);
const html = (text: string) => render(<RichText text={text} />).container.innerHTML;

describe('RichText', () => {
  it('shows a server trend mark green with ▲ for a rise and red with ▼ for a fall', () => {
    const { container } = render(<RichText text={'Up \u0002+6.3%\u0004 and down \u0003-Rp 400M\u0004.'} />);
    const up = container.querySelector('.c-rt__up')!;
    const down = container.querySelector('.c-rt__down')!;
    expect(up.textContent).toBe('▲ +6.3%');
    expect(down.textContent).toBe('▼ -Rp 400M');
    expect(up.querySelector('[aria-hidden="true"]')!.textContent).toBe('▲ ');
  });
  it('drops unpaired trend marks', () => {
    const { container } = render(<RichText text={'a \u0002b c\u0003'} />);
    expect(container.textContent).toBe('a b c');
    expect(container.querySelector('.c-rt__up, .c-rt__down')).toBeNull();
  });
  it('trend marks work inside bold and list items', () => {
    const { container } = render(<RichText text={'- **\u0002+5%\u0004** growth'} />);
    expect(container.querySelector('li strong .c-rt__up')!.textContent).toBe('▲ +5%');
  });
  it('renders links underlined with safe attributes', () => {
    render(<RichText text="See [the report](https://example.com/r?a=1) now" />);
    const a = screen.getByRole('link', { name: 'the report' });
    expect(a.getAttribute('href')).toBe('https://example.com/r?a=1');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.classList.contains('c-rt__link')).toBe(true);
  });
  it('links bare URLs without the trailing punctuation', () => {
    render(<RichText text="Open https://example.com/x. Thanks" />);
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://example.com/x');
  });
  it('does not link javascript: URLs', () => {
    render(<RichText text="[click](javascript:alert(1)) and [d](data:text/html,x)" />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(document.body.textContent).toContain('click');
  });
  it('renders bold, italic and code', () => {
    const out = html('**Key** and *soft* and _also_ and `x_y`');
    expect(out).toContain('<strong>Key</strong>');
    expect(out).toContain('<em>soft</em>');
    expect(out).toContain('<em>also</em>');
    expect(out).toContain('<code>x_y</code>');
  });
  it('keeps snake_case words intact', () => {
    expect(html('use sum_amount_total here')).not.toContain('<em>');
  });
  it('renders bullet and numbered lists', () => {
    const { container } = render(<RichText text={'Intro\n- one\n* two\n• three\n\n1. first\n2. second'} />);
    expect(container.querySelectorAll('ul > li')).toHaveLength(3);
    expect(container.querySelectorAll('ol > li')).toHaveLength(2);
  });
  it('splits paragraphs on blank lines and keeps single newlines as breaks', () => {
    const { container } = render(<RichText text={'a\nb\n\nc'} />);
    expect(container.querySelectorAll('p')).toHaveLength(2);
    expect(container.querySelectorAll('p')[0].querySelectorAll('br')).toHaveLength(1);
  });
  it('renders headings as a bold line, not a heading element', () => {
    const { container } = render(<RichText text={'## Summary\nbody'} />);
    expect(container.querySelector('h1,h2,h3')).toBeNull();
    expect(container.querySelector('.c-rt__h')?.textContent).toBe('Summary');
  });
  it('shows only the text of a blocked link', () => {
    expect(render(<RichText text="[click](javascript:alert(1))" />).container.textContent).toBe('click');
  });
  it('links uppercase-scheme URLs', () => {
    render(<RichText text="go HTTPS://example.com/a" />);
    expect(screen.getByRole('link')).toBeTruthy();
  });
  it('keeps numbering across loose list items', () => {
    const { container } = render(<RichText text={'1. a\n\n2. b\n\n3. c'} />);
    expect([...container.querySelectorAll('ol')].map((o) => o.getAttribute('start'))).toEqual(['1', '2', '3']);
  });
  it('renders a long padded heading quickly', () => {
    const t0 = performance.now();
    render(<RichText text={'# Title' + ' '.repeat(1900) + 'x '} />);
    expect(performance.now() - t0).toBeLessThan(50);
  });
  it('renders HTML-looking input as text', () => {
    const { container } = render(<RichText text={'<img src=x onerror=alert(1)> <b>hi</b>'} />);
    expect(container.querySelector('img,b')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});
