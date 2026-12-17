// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import DocumentPreviewDrawer from '@/components/documents/DocumentPreviewDrawer';

/**
 * The preview studio is the "show me the paper before I send it" step. It has
 * to open on the A4 sheet, let the reader switch to the branded PDF, and get
 * out of the way on Esc — including returning focus to the button that opened
 * it, and never leaving the body scroll-locked.
 */

afterEach(cleanup);

const setup = () =>
  render(
    <DocumentPreviewDrawer
      title="Waybill"
      reference="048"
      pdfHref="/api/pdf/report/waybill/abc"
      pageHref="/documents/waybill/abc"
      preview={<article data-testid="sheet">A4 sheet body</article>}
    />,
  );

describe('DocumentPreviewDrawer', () => {
  it('starts closed', () => {
    setup();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens on the A4 sheet when the trigger is pressed', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /preview/i }));

    const dialog = screen.getByRole('dialog', { name: /waybill preview/i });
    expect(dialog).toBeTruthy();
    expect(screen.getByTestId('sheet')).toBeTruthy();
  });

  it('shows the same render on both tabs — no second layout to drift', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /preview/i }));

    expect(screen.getByRole('tab', { name: /a4 sheet/i }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: /pdf/i }));
    expect(screen.getByRole('tab', { name: /pdf/i }).getAttribute('aria-selected')).toBe('true');

    const frame = screen.getByTitle('Waybill PDF') as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toBe('/api/pdf/report/waybill/abc');
  });

  it('loads the PDF from the same endpoint the download link uses', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /preview/i }));

    const downloads = screen.getAllByRole('link', { name: /download pdf/i });
    expect(downloads.length).toBeGreaterThan(0);
    for (const link of downloads) {
      expect(link.getAttribute('href')).toBe('/api/pdf/report/waybill/abc');
    }
  });

  it('closes on Esc and restores focus + body scroll', async () => {
    setup();
    const trigger = screen.getByRole('button', { name: /preview/i });
    fireEvent.click(trigger);

    expect(document.body.style.overflow).toBe('hidden');
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.body.style.overflow).toBe('');
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('copies the reference to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    setup();
    fireEvent.click(screen.getByRole('button', { name: /preview/i }));
    fireEvent.click(screen.getByRole('button', { name: /copy ref/i }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('048'));
    expect(await screen.findByText(/copied/i)).toBeTruthy();
  });
});
