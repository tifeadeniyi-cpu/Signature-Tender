import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { LEGAL_DOCS } from './content';
import { LegalDocBody } from '../../components/legal-doc';

describe('legal pages', () => {
  it('publish all four pages with no draft placeholders', () => {
    expect(Object.keys(LEGAL_DOCS).sort()).toEqual(['esign-disclosure', 'privacy', 'refunds', 'terms']);
    for (const d of Object.values(LEGAL_DOCS)) {
      expect(d.body).not.toMatch(/\[(date|Lawyer|Storage|while|business mailbox)/i);
      expect(d.body).not.toMatch(/Myllenn/);
    }
  });
  it('renders headings, tables and lists as markup without interpreting HTML', () => {
    const html = renderToStaticMarkup(createElement(LegalDocBody, { body: LEGAL_DOCS.refunds!.body + '\n\n<script>x</script>' }));
    expect(html).toContain('<table');
    expect(html).toContain('Credit pack (5, 10, 25 or 100)');
    expect(html).not.toContain('<script>');
    const terms = renderToStaticMarkup(createElement(LegalDocBody, { body: LEGAL_DOCS.terms!.body }));
    expect(terms).toContain('<h2');
    expect(terms).toContain('<ul');
    expect(renderToStaticMarkup(createElement(LegalDocBody, { body: LEGAL_DOCS['esign-disclosure']!.body }))).toContain('<strong>Your choice.</strong>');
  });
});
