import { expectNoTextAssist } from '../../test-utils/textAssist';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryPanel } from './HistoryPanel';
import * as transcriptActions from '@/components/ui/smart-overflow/smart-overflow';
import * as history from '../../lib/history';
import type { HistoryEntry } from '../../lib/history';

const invoke = vi.fn().mockResolvedValue(0);
const save = vi.fn().mockResolvedValue('/Users/me/Documents/murmur-history.md');

vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: (...args: unknown[]) => save(...args) }));

// The Pointer Capture API stub used by HoldToDeleteButton's synthetic
// PointerEvents lives in vitest.setup.ts (shared across test files).

function entry(overrides: Partial<HistoryEntry> & { id: string }): HistoryEntry {
  return {
    text: 'hello world',
    timestamp: Date.UTC(2026, 6, 18, 12),
    duration: 3,
    source: 'recording',
    ...overrides,
  };
}

const ENTRIES: HistoryEntry[] = [
  entry({ id: 'mic', text: 'ship the Tauri release notes' }),
  entry({ id: 'file', text: 'imported meeting audio', source: 'file', sourceName: 'standup.wav' }),
  entry({ id: 'note', text: 'remember the invariant', timestamp: Date.UTC(2026, 6, 18, 13) }),
];

describe('HistoryPanel', () => {
  let container: HTMLDivElement;
  let root: Root;
  let writeText: ReturnType<typeof vi.fn>;

  const buttons = () => Array.from(document.querySelectorAll<HTMLElement>('button, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'));
  const byText = (text: string) => buttons().find((b) => b.textContent === text);
  const cardText = () => Array.from(container.querySelectorAll('article')).map((a) => a.textContent ?? '');
  const searchShell = () => container.querySelector('[data-testid="history-search-shell"]') as HTMLDivElement;
  const searchInput = () => container.querySelector('input[type="search"]') as HTMLInputElement;
  const searchClose = () => container.querySelector('[aria-label="Clear transcript search"]') as HTMLButtonElement;
  const moreActions = () => container.querySelector('[aria-label="More history actions"]') as HTMLButtonElement;
  const deleteShown = () => document.querySelector('[aria-label^="Hold to delete"]') as HTMLButtonElement | null;
  const filterTrigger = () => container.querySelector('[aria-label^="Filter transcripts"]') as HTMLButtonElement;
  const filterOption = (label: string) => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitemcheckbox"]'))
    .find((item) => item.textContent === label);
  // The filter menu stays open between choices so several can be combined.
  async function choose(label: string) {
    if (!filterOption(label)) await act(async () => filterTrigger().click());
    await act(async () => filterOption(label)!.click());
  }

  async function render(props: Partial<Parameters<typeof HistoryPanel>[0]> = {}) {
    await act(async () => {
      root.render(
        <HistoryPanel
          entries={ENTRIES}
          onClear={vi.fn()}
          onDeleteEntries={vi.fn()}
          {...props}
        />,
      );
    });
  }

  async function type(value: string) {
    const input = searchInput();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  async function quickClick(button: HTMLButtonElement) {
    await act(async () => {
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(50);
      button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    invoke.mockClear();
    save.mockClear();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps the empty state when there is no history', async () => {
    await render({ entries: [] });
    expect(container.textContent).toContain('No dictations yet');
    expect(searchInput().disabled).toBe(true);
    expectNoTextAssist(searchInput());
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Filter transcripts"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('[aria-label="More history actions"]')?.disabled).toBe(true);
    expect(container.textContent).not.toMatch(/\d+ entr/);
    expect(container.querySelector('.history-filtered-note')).toBeNull();
  });

  it('orders entries newest first', async () => {
    await render();
    expect(cardText()[0]).toContain('remember the invariant');
    expect(container.querySelector('.history-filtered-note')).toBeNull();
    expect(container.textContent).not.toContain('3 entries');
  });

  it('renders long history in bounded batches without hiding older entries', async () => {
    // Keep the transcript rows and export menu real. Per-row menus and locale
    // formatting are exercised by the smaller interaction tests.
    vi.spyOn(transcriptActions, 'default').mockReturnValue(null);
    vi.spyOn(history, 'formatTimestamp').mockReturnValue('12:00 PM');
    const entries = Array.from({ length: 31 }, (_, index) => entry({
      id: `entry-${index}`,
      text: `transcript ${index}`,
      timestamp: Date.UTC(2026, 6, 18, 12, index),
    }));
    await render({ entries });

    const initialCards = cardText();
    expect(initialCards).toHaveLength(30);
    expect(initialCards[29]).toMatch(/transcript 1(?!\d)/);
    expect(byText('Show 1 older')).toBeTruthy();

    await act(async () => moreActions().click());
    const copyJson = document.querySelector(
      '[aria-label="Copy 31 shown as JSON"]',
    ) as HTMLElement;
    await act(async () => copyJson.click());
    const lastCall = writeText.mock.calls[writeText.mock.calls.length - 1];
    const exported = JSON.parse(lastCall[0] as string) as { count: number; entries: { id: string }[] };
    expect(exported.count).toBe(31);
    expect(exported.entries).toContainEqual(expect.objectContaining({ id: 'entry-0' }));

    await act(async () => byText('Show 1 older')!.click());
    const expandedCards = cardText();
    expect(expandedCards).toHaveLength(31);
    expect(expandedCards[30]).toContain('transcript 0');
    expect(byText('Show 1 older')).toBeUndefined();
  });

  it('expands and collapses only overflowing transcripts', async () => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
      unobserve() {}
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.textContent?.includes('a transcript long enough to overflow') ? 80 : 40;
    });
    await render({
      entries: [
        entry({ id: 'short', text: 'short transcript' }),
        entry({ id: 'long', text: 'a transcript long enough to overflow' }),
      ],
    });

    expect(buttons().filter((button) => button.textContent === 'Show more')).toHaveLength(1);
    await act(async () => byText('Show more')!.click());
    expect(byText('Show less')).toBeTruthy();
    await act(async () => byText('Show less')!.click());
    expect(buttons().filter((button) => button.textContent === 'Show more')).toHaveLength(1);
  });

  it('filters as you type and highlights the match', async () => {
    await render();
    await type('tauri');
    expect(cardText()).toHaveLength(1);
    expect(container.querySelector('mark')?.textContent).toBe('Tauri');
    expect(container.querySelector('.history-filtered-note')?.textContent).toBe('Showing 1 of 3Show all');
    await act(async () => byText('Show all')!.click());
    expect(cardText()).toHaveLength(3);
    expect(document.activeElement).toBe(searchInput());
  });

  it('updates the same live region from the first search to no results and back', async () => {
    await render();
    const status = container.querySelector('.shrink-0 > [role="status"]')!;
    expect(status.textContent).toBe('');
    await type('tauri');
    expect(status.textContent).toBe('Showing 1 of 3');
    await type('zzzz');
    expect(status.textContent).toBe('No matching transcripts');
    await act(async () => byText('Show all')!.click());
    expect(status.textContent).toBe('');
    expect(status.isConnected).toBe(true);
  });

  it('shows a late match in context and always copies the complete entry', async () => {
    const text = 'Beginning of entry. '.repeat(20) + 'The final keyword.';
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(120);
    await render({ entries: [entry({ id: 'long', text })] });
    await type('keyword');
    const body = container.querySelector('.transcript-text')!;
    expect(body.textContent).toMatch(/^… .*final keyword/);
    expect(body.querySelector('mark')?.textContent).toBe('keyword');
    await act(async () => container.querySelector('article')!.click());
    expect(writeText).toHaveBeenCalledWith(text);
    await act(async () => byText('Show more')!.click());
    expect(body.textContent).toBe(text);
    await act(async () => byText('Show less')!.click());
    expect(body.textContent).toMatch(/^… /);
    await type('');
    expect(body.textContent).toBe(text);
  });

  it('highlights searches that only match the file name', async () => {
    await render();
    await type('standup');
    expect(container.querySelector('.transcript-file mark')?.textContent).toBe('standup');
  });

  it('does not count a blank search as filtering', async () => {
    await render();
    await type('   ');
    expect(cardText()).toHaveLength(3);
    expect(container.querySelector('.history-filtered-note')).toBeNull();
  });

  it('refreshes date-filtered results when the window regains focus', async () => {
    const firstDay = new Date(2026, 6, 18, 12).getTime();
    const nextDay = new Date(2026, 6, 19, 12).getTime();
    vi.spyOn(Date, 'now').mockReturnValue(firstDay);
    await render({ entries: [entry({ id: 'dated', timestamp: firstDay })] });
    await choose('Today');
    expect(cardText()).toHaveLength(1);
    vi.spyOn(Date, 'now').mockReturnValue(nextDay);
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(cardText()).toHaveLength(0);
    expect(container.textContent).toContain('No matching transcripts');
  });

  it('includes new transcripts without waiting for focus or midnight', async () => {
    const start = new Date(2026, 6, 18, 12).getTime();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    const first = entry({ id: 'first', timestamp: start, text: 'first transcript' });
    await render({ entries: [first] });
    await choose('Today');
    clock.mockReturnValue(start + 60_000);
    await render({ entries: [first, entry({
      id: 'new', timestamp: start + 60_000, text: 'new transcript',
    })] });
    expect(cardText()).toHaveLength(2);
    expect(cardText()[0]).toContain('new transcript');
  });

  it('shows an empty-result state that resets the filters', async () => {
    await render();
    await choose('Today');
    await act(async () => filterTrigger().click());
    await type('nothing matches this');
    expect(container.textContent).toContain('No matching transcripts');
    expect(buttons().filter((button) => button.textContent === 'Show all')).toHaveLength(1);
    await act(async () => byText('Show all')!.click());
    expect(cardText()).toHaveLength(3);
    expect(searchInput().value).toBe('');
    expect(filterTrigger().getAttribute('aria-label')).toBe('Filter transcripts');
    expect(container.querySelector('.history-filtered-note')).toBeNull();
  });

  it('filters by source from one menu and names the active filters on the trigger', async () => {
    await render();
    expect(filterTrigger().textContent).toBe('Filter');
    await act(async () => filterTrigger().click());
    expect(filterOption('Everything')!.getAttribute('aria-checked')).toBe('true');
    expect(filterOption('Any time')!.getAttribute('aria-checked')).toBe('true');
    await choose('Files');
    expect(filterOption('Everything')!.getAttribute('aria-checked')).toBe('false');
    expect(filterOption('Files')!.getAttribute('aria-checked')).toBe('true');
    expect(cardText()).toHaveLength(1);
    expect(cardText()[0]).toContain('standup.wav');
    expect(filterTrigger().textContent).toBe('Files');
    await choose('Today');
    expect(filterTrigger().textContent).toBe('2 filters');
    expect(filterTrigger().getAttribute('aria-label')).toBe('Filter transcripts: 2 filters, Files · Today');
    await act(async () => byText('Clear filters')!.click());
    expect(filterTrigger().textContent).toBe('Filter');
    expect(cardText()).toHaveLength(3);
  });

  it('tags only file entries, not every spoken one', async () => {
    await render();
    const spoken = Array.from(container.querySelectorAll('article')).find((card) => card.textContent?.includes('ship the Tauri'))!;
    expect(spoken.querySelector('.transcript-meta')).toBeNull();
    expect(spoken.textContent).not.toContain('Mic');
    expect(cardText().find((text) => text.includes('imported meeting audio'))).toContain('standup.wav');
  });

  it('pins an entry and filters pinned results without changing export scope', async () => {
    const onTogglePinned = vi.fn();
    await render({
      entries: [
        entry({ id: 'pinned', text: 'keep this snippet', pinned: true }),
        entry({ id: 'other', text: 'temporary note' }),
      ],
      onTogglePinned,
      pinnedCount: 1,
    });
    await choose('Pinned only');
    expect(cardText()).toHaveLength(1);
    expect(cardText()[0]).toContain('keep this snippet');
    expect(filterOption('Pinned only')!.getAttribute('aria-checked')).toBe('true');
    await choose('Pinned only');
    expect(filterOption('Pinned only')!.getAttribute('aria-checked')).toBe('false');
    expect(cardText()).toHaveLength(2);
    await act(async () => filterTrigger().click());
    const otherCard = Array.from(container.querySelectorAll('article')).find((card) => card.textContent?.includes('temporary note'))!;
    await act(async () => (otherCard.querySelector('[aria-label="More transcript actions"]') as HTMLElement).click());
    await act(async () => byText('Pin transcript')!.click());
    expect(onTogglePinned).toHaveBeenCalledWith(expect.objectContaining({ id: 'other' }));
  });

  it('copies only the visible entries as markdown', async () => {
    await render();
    await type('tauri');
    await act(async () => moreActions().click());
    const copyMarkdown = document.querySelector(
      '[aria-label="Copy 1 shown as Markdown"]',
    ) as HTMLElement;
    await act(async () => copyMarkdown.click());
    const calls = writeText.mock.calls;
    const written = calls[calls.length - 1][0] as string;
    expect(written).toContain('# Murmur transcript history');
    expect(written).toContain('ship the Tauri release notes');
    expect(written).not.toContain('imported meeting audio');
    expect(container.textContent).toContain('Copied 1 entry');
  });

  it('offers Delete shown only while search or filters narrow history', async () => {
    await render();
    await act(async () => moreActions().click());
    expect(deleteShown()).toBeNull();

    await act(async () => moreActions().click());
    await type('tauri');
    await act(async () => moreActions().click());
    expect(deleteShown()?.textContent).toContain('Hold to delete 1 shown');
  });

  it('moves only the selected transcript to Trash with one press', async () => {
    const target = entry({ id: 'target', text: 'delete this transcript', pinned: true });
    const other = entry({ id: 'other', text: 'keep this transcript', pinned: true });
    const onDeleteEntries = vi.fn();
    await render({ entries: [target, other], onDeleteEntries });

    const targetCard = Array.from(container.querySelectorAll<HTMLElement>('[data-testid="transcript-card"]'))
      .find((card) => card.textContent?.includes('delete this transcript'))!;
    const targetActions = targetCard.querySelector('[aria-label="More transcript actions"]') as HTMLButtonElement;
    await act(async () => targetActions.click());

    const menuItem = (label: string) => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      .find((item) => item.textContent === label);
    const deleteAction = menuItem('Delete')!;
    await act(async () => deleteAction.click());

    expect(onDeleteEntries).toHaveBeenCalledOnce();
    expect(onDeleteEntries).toHaveBeenCalledWith([target]);
  });

  it('ignores the second press of a double-click on Delete', async () => {
    const target = entry({ id: 'target', text: 'delete this transcript', pinned: true });
    const onDeleteEntries = vi.fn();
    await render({ entries: [target], onDeleteEntries });
    await act(async () => (container.querySelector('[aria-label="More transcript actions"]') as HTMLButtonElement).click());
    const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent === 'Delete')!;
    await act(async () => {
      item.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      item.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    });
    expect(onDeleteEntries).toHaveBeenCalledExactlyOnceWith([target]);
  });

  it('closing or leaving the delete menu alone never trashes an entry', async () => {
    vi.useFakeTimers();
    try {
      const target = entry({ id: 'target', text: 'delete this transcript', pinned: true });
      const onDeleteEntries = vi.fn();
      await render({ entries: [target], onDeleteEntries });
      const trigger = () => container.querySelector('[aria-label="More transcript actions"]') as HTMLButtonElement;
      const item = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .find((el) => el.textContent === 'Delete');
      await act(async () => trigger().click());
      expect(item()).toBeDefined();
      await act(async () => vi.advanceTimersByTime(4_000));
      expect(item()).toBeDefined();
      await act(async () => trigger().click());
      await act(async () => vi.advanceTimersByTime(500));
      expect(onDeleteEntries).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  describe('Show what Murmur changed', () => {
    const recorded = entry({
      id: 'recorded',
      text: 'So we ship on Friday.',
      rawText: 'um so we ship on friday',
      recording: {
        recordingId: 4,
        modelId: 'parakeet-v3',
        profileId: null,
        stages: [
          { stage: 'cleanup', outcome: 'applied', changed: true },
          { stage: 'smart_correction', outcome: 'applied', changed: false },
        ],
      },
    });
    const exact = entry({ id: 'exact', text: 'leave it alone', rawText: 'leave it alone' });
    const legacy = entry({ id: 'legacy', text: 'older entry without raw text' });

    const cardFor = (text: string) => Array.from(container.querySelectorAll<HTMLElement>('[data-testid="transcript-card"]'))
      .find((card) => card.textContent?.includes(text))!;
    const menuItems = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map((item) => item.textContent);
    async function openMenu(text: string) {
      await act(async () => (cardFor(text).querySelector('[aria-label="More transcript actions"]') as HTMLElement).click());
    }
    async function chooseItem(label: string) {
      const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((node) => node.textContent === label)!;
      await act(async () => item.click());
    }

    it('is absent while the setting is off (the default)', async () => {
      await render({ entries: [recorded] });
      await openMenu('So we ship on Friday.');
      expect(menuItems()).not.toContain('Show what changed');
      expect(container.querySelector('[aria-label="What Murmur changed"]')).toBeNull();
    });

    it('shows a word diff, the changing stages, and copies what was heard', async () => {
      await render({ entries: [recorded], showRecognition: true });
      await openMenu('So we ship on Friday.');
      await chooseItem('Show what changed');

      const panel = container.querySelector('[aria-label="What Murmur changed"]') as HTMLElement;
      expect(panel.textContent).toContain('2 changes from what was heard.');
      expect(panel.textContent).toContain('Changed by Cleanup.');
      expect(Array.from(panel.querySelectorAll('del')).map((node) => node.textContent)).toEqual(['removed: um so', 'removed: friday']);
      expect(Array.from(panel.querySelectorAll('ins')).map((node) => node.textContent)).toEqual(['added: So', 'added: Friday.']);
      // The delivered transcript itself is unchanged.
      expect(cardFor('So we ship on Friday.').querySelector('.transcript-text')!.textContent).toBe('So we ship on Friday.');

      await act(async () => (Array.from(panel.querySelectorAll('button')).find((b) => b.textContent === 'Copy what was heard')!).click());
      expect(writeText).toHaveBeenCalledWith('um so we ship on friday');
      expect(container.textContent).toContain('Copied what was heard.');

      await openMenu('So we ship on Friday.');
      await chooseItem('Hide what changed');
      expect(container.querySelector('[aria-label="What Murmur changed"]')).toBeNull();
    });

    it('does not copy the card when the comparison panel is clicked', async () => {
      await render({ entries: [recorded], showRecognition: true });
      await openMenu('So we ship on Friday.');
      await chooseItem('Show what changed');
      writeText.mockClear();
      await act(async () => (container.querySelector('[aria-label="What Murmur changed"]') as HTMLElement).click());
      expect(writeText).not.toHaveBeenCalled();
    });

    it('says an unchanged dictation was delivered as recognized', async () => {
      await render({ entries: [exact], showRecognition: true });
      await openMenu('leave it alone');
      await chooseItem('Show what changed');
      const panel = container.querySelector('[aria-label="What Murmur changed"]') as HTMLElement;
      expect(panel.textContent).toBe('Delivered exactly as recognized.');
      expect(panel.querySelector('button')).toBeNull();
    });

    it('offers nothing for entries saved without raw recognition', async () => {
      await render({ entries: [legacy], showRecognition: true });
      await openMenu('older entry without raw text');
      expect(menuItems()).not.toContain('Show what changed');
    });
  });

  describe('app profile view', () => {
    const recordingContext = (profileId: string | null) => ({ recordingId: 1, modelId: 'parakeet-v3', profileId, stages: [] });
    const slack = entry({ id: 'slack', schemaVersion: 2, text: 'post the standup notes', recording: recordingContext('Slack') });
    const editor = entry({ id: 'editor', schemaVersion: 2, text: 'rename the helper', recording: recordingContext('Editor'), timestamp: Date.UTC(2026, 6, 18, 11) });
    const global = entry({ id: 'global', schemaVersion: 2, text: 'buy oat milk', recording: recordingContext(null), timestamp: Date.UTC(2026, 6, 18, 10) });
    const imported = entry({ id: 'file', text: 'imported meeting audio', source: 'file', sourceName: 'standup.wav', timestamp: Date.UTC(2026, 6, 18, 9) });
    const profiledEntries = [imported, global, editor, slack];
    const tagFor = (text: string) => Array.from(container.querySelectorAll('article'))
      .find((card) => card.textContent?.includes(text))!.querySelector('.transcript-profile-tag');

    it('adds no tags and no App section while the setting is off (the default)', async () => {
      await render({ entries: profiledEntries });
      expect(container.querySelector('.transcript-profile-tag')).toBeNull();
      await act(async () => filterTrigger().click());
      expect(filterOption('Any app')).toBeUndefined();
      expect(filterOption('Slack')).toBeUndefined();
    });

    it('tags dictations with their profile and leaves global and file entries untagged', async () => {
      await render({ entries: profiledEntries, showProfile: true });
      expect(tagFor('post the standup')!.textContent).toBe('App profile: Slack');
      expect(tagFor('rename the helper')!.getAttribute('title')).toBe('App profile: Editor');
      expect(tagFor('buy oat milk')).toBeNull();
      expect(tagFor('imported meeting audio')).toBeNull();
      // Delivered text is untouched by the tag.
      expect(Array.from(container.querySelectorAll('.transcript-text')).map((node) => node.textContent))
        .toContain('post the standup notes');
    });

    it('filters by one app, by no profile, and composes with the other filters', async () => {
      await render({ entries: profiledEntries, showProfile: true });
      await act(async () => filterTrigger().click());
      expect(filterOption('Any app')!.getAttribute('aria-checked')).toBe('true');
      expect(filterOption('Editor')).toBeDefined();
      await choose('Slack');
      expect(cardText()).toHaveLength(1);
      expect(cardText()[0]).toContain('post the standup notes');
      expect(filterTrigger().textContent).toBe('Slack');
      expect(container.querySelector('.history-filtered-note')!.textContent).toContain('Showing 1 of 4');

      await choose('No app profile');
      expect(cardText()).toHaveLength(2);
      await choose('Spoken');
      expect(cardText()).toHaveLength(1);
      expect(cardText()[0]).toContain('buy oat milk');
      expect(filterTrigger().getAttribute('aria-label')).toBe('Filter transcripts: 2 filters, Spoken · No app profile');

      await act(async () => byText('Clear filters')!.click());
      expect(cardText()).toHaveLength(4);
      expect(filterTrigger().textContent).toBe('Filter');
    });

    it('drops an active profile filter when the setting is turned off or the profile leaves history', async () => {
      await render({ entries: profiledEntries, showProfile: true });
      await choose('Slack');
      expect(cardText()).toHaveLength(1);
      await render({ entries: profiledEntries, showProfile: false });
      expect(cardText()).toHaveLength(4);
      expect(filterTrigger().textContent).toBe('Filter');

      // Turning it back on does not resurrect the dropped choice.
      await render({ entries: profiledEntries, showProfile: true });
      expect(cardText()).toHaveLength(4);
      await choose('Editor');
      expect(cardText()).toHaveLength(1);
      await render({ entries: [imported, global, slack], showProfile: true });
      expect(cardText()).toHaveLength(3);
      expect(container.querySelector('.history-filtered-note')).toBeNull();
      await render({ entries: profiledEntries, showProfile: true });
      expect(cardText()).toHaveLength(4);
    });

    it('hides the App section when no entry has a profile', async () => {
      await render({ entries: [global, imported], showProfile: true });
      await act(async () => filterTrigger().click());
      expect(filterOption('Any app')).toBeUndefined();
    });
  });

  it('deletes the exact filtered subset, including a pin, without matching duplicate ids', async () => {
    vi.useFakeTimers();
    const matching = entry({ id: 'duplicate', text: 'remove alpha', pinned: true });
    const nonmatching = entry({ id: 'duplicate', text: 'keep beta', pinned: true });
    const onDeleteEntries = vi.fn();
    const onClear = vi.fn();
    await render({ entries: [matching, nonmatching], onDeleteEntries, onClear });
    await type('alpha');
    await act(async () => moreActions().click());

    const button = deleteShown()!;
    await quickClick(button);
    expect(onDeleteEntries).not.toHaveBeenCalled();
    await quickClick(button);

    expect(onDeleteEntries).toHaveBeenCalledOnce();
    expect(onDeleteEntries).toHaveBeenCalledWith([matching]);
    expect(onClear).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('deletes every matching entry beyond the mounted batch', async () => {
    vi.useFakeTimers();
    const matches = Array.from({ length: 35 }, (_, index) => entry({
      id: `match-${index}`,
      text: `matched transcript ${index}`,
      timestamp: Date.UTC(2026, 6, 18, 12, index),
    }));
    const nonmatches = Array.from({ length: 5 }, (_, index) => entry({
      id: `other-${index}`,
      text: `other transcript ${index}`,
    }));
    const onDeleteEntries = vi.fn();
    await render({ entries: [...matches, ...nonmatches], onDeleteEntries });
    await type('matched');
    expect(cardText()).toHaveLength(30);
    await act(async () => moreActions().click());

    const button = deleteShown()!;
    await quickClick(button);
    await quickClick(button);

    expect(onDeleteEntries).toHaveBeenCalledOnce();
    const deleted = onDeleteEntries.mock.calls[0][0] as HistoryEntry[];
    expect(deleted).toHaveLength(35);
    expect(new Set(deleted)).toEqual(new Set(matches));
    vi.useRealTimers();
  });

  it('disarms Delete shown after four seconds', async () => {
    vi.useFakeTimers();
    const onDeleteEntries = vi.fn();
    await render({ onDeleteEntries });
    await type('tauri');
    await act(async () => moreActions().click());

    const button = deleteShown()!;
    await quickClick(button);
    expect(button.textContent).toContain('Click again to delete 1 shown');
    await act(async () => vi.advanceTimersByTime(4000));
    expect(button.textContent).toContain('Hold to delete 1 shown');
    await quickClick(button);

    expect(onDeleteEntries).not.toHaveBeenCalled();
    expect(button.textContent).toContain('Click again to delete 1 shown');
    vi.useRealTimers();
  });

  it('disarms an armed delete when the shown scope changes', async () => {
    vi.useFakeTimers();
    const alpha = entry({ id: 'alpha', text: 'alpha transcript' });
    const beta = entry({ id: 'beta', text: 'beta transcript' });
    const onDeleteEntries = vi.fn();
    await render({ entries: [alpha, beta], onDeleteEntries });
    await type('alpha');
    await act(async () => moreActions().click());
    await quickClick(deleteShown()!);

    await type('beta');
    const changedScopeButton = deleteShown()!;
    expect(changedScopeButton.textContent).toContain('Hold to delete 1 shown');
    await quickClick(changedScopeButton);
    expect(onDeleteEntries).not.toHaveBeenCalled();
    await quickClick(changedScopeButton);

    expect(onDeleteEntries).toHaveBeenCalledWith([beta]);
    vi.useRealTimers();
  });

  it('reports a per-entry clipboard failure without copying another entry', async () => {
    writeText.mockRejectedValueOnce(new Error('clipboard unavailable'));
    await render();

    const newestCard = Array.from(container.querySelectorAll('article')).find((card) =>
      card.textContent?.includes('remember the invariant'),
    )!;
    await act(async () => (newestCard as HTMLElement).click());

    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith('remember the invariant');
    expect(container.textContent).toContain('Could not copy to the clipboard.');
    expect(newestCard.getAttribute('data-copied')).toBe('false');
  });

  it('copies the full transcript by clicking the row and reports success', async () => {
    const fullText = 'a complete transcript that can be visually truncated';
    await render({ entries: [entry({ id: 'full', text: fullText })] });
    const card = container.querySelector('[data-testid="transcript-card"]') as HTMLElement;

    await act(async () => card.querySelector('.transcript-text')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    expect(writeText).toHaveBeenCalledWith(fullText);
    expect(card.dataset.copied).toBe('true');
    expect(card.textContent).toContain('Copied');
    expect(card.getAttribute('aria-label')).toContain('Press Enter or Space to copy');
  });

  it('reports copy success on a middle row without changing its group position', async () => {
    await render({
      entries: [
        entry({ id: 'oldest', text: 'oldest row', timestamp: Date.UTC(2026, 6, 18, 10) }),
        entry({ id: 'middle', text: 'middle row', timestamp: Date.UTC(2026, 6, 18, 11) }),
        entry({ id: 'newest', text: 'newest row', timestamp: Date.UTC(2026, 6, 18, 12) }),
      ],
    });
    const middleCard = Array.from(container.querySelectorAll('[data-testid="transcript-card"]'))
      .find((card) => card.textContent?.includes('middle row')) as HTMLElement;

    expect(middleCard.dataset.dayEnd).toBe('false');
    await act(async () => middleCard.click());

    expect(middleCard.dataset.copied).toBe('true');
    expect(middleCard.dataset.dayEnd).toBe('false');
    expect(middleCard.querySelector('.transcript-copy-feedback')?.textContent).toBe('Copied');
    expect(middleCard.querySelector('[data-action-id="copy"]')?.textContent).toBe('Copied');
  });

  it.each([' ', 'Enter'])('copies the focused row with %j', async (key) => {
    await render({ entries: [entry({ id: 'keyboard', text: 'keyboard copy' })] });
    const card = container.querySelector('[data-testid="transcript-card"]') as HTMLElement;
    await act(async () => card.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
    expect(writeText).toHaveBeenCalledWith('keyboard copy');
  });

  it('does not copy when nested transcript actions are used', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(20);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(80);
    await render({ entries: [entry({ id: 'nested', text: 'long transcript for nested controls' })] });

    await act(async () => byText('Show more')!.click());
    expect(writeText).not.toHaveBeenCalled();
    const moreTranscriptActions = container.querySelector(
      '[aria-label="More transcript actions"]',
    ) as HTMLButtonElement;
    await act(async () => moreTranscriptActions.click());
    await act(async () => byText('Pin transcript')!.click());
    expect(writeText).not.toHaveBeenCalled();
  });

  it('saves an export through the native dialog and the validated command', async () => {
    await render();
    await act(async () => moreActions().click());
    const saveJson = document.querySelector(
      '[aria-label="Save 3 shown as JSON"]',
    ) as HTMLElement;
    await act(async () => saveJson.click());
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0][0].defaultPath).toMatch(/^murmur-history-.*\.json$/);
    const [command, payload] = invoke.mock.calls[invoke.mock.calls.length - 1];
    expect(command).toBe('save_text_export');
    expect(JSON.parse((payload as { contents: string }).contents).schema).toBe('murmur.history.v2');
    expect(container.textContent).toContain('Saved 3 entries');
  });

  it('says nothing when the save dialog is cancelled', async () => {
    save.mockResolvedValueOnce(null);
    await render();
    await act(async () => moreActions().click());
    const saveMarkdown = document.querySelector(
      '[aria-label="Save 3 shown as Markdown"]',
    ) as HTMLElement;
    await act(async () => saveMarkdown.click());
    expect(invoke.mock.calls.filter(([name]) => name === 'save_text_export')).toHaveLength(0);
    expect(container.textContent).not.toContain('Saved');
  });

  // The hold-to-delete control drives its visible progress fill through
  // Motion's rAF-based animation, which fake timers cannot usefully observe
  // in jsdom. The actual commit path (and this test) is the plain
  // `setTimeout(..., holdDuration)` in HoldToDeleteButton's pointerdown
  // handler, so we assert on that instead of the animated fill.
  it('clears history only after holding the clear control for the full duration', async () => {
    vi.useFakeTimers();
    const onClear = vi.fn();
    await render({ onClear });

    await act(async () => moreActions().click());
    const clear = buttons().find((b) => b.textContent?.includes('Hold to clear history'))!;
    expect(clear).toBeTruthy();

    await act(async () => {
      clear.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    expect(onClear).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1200);
    });
    expect(onClear).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('does not clear history when the hold is released early', async () => {
    vi.useFakeTimers();
    const onClear = vi.fn();
    await render({ onClear });

    await act(async () => moreActions().click());
    const clear = buttons().find((b) => b.textContent?.includes('Hold to clear history'))!;

    await act(async () => {
      clear.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
      clear.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(onClear).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('cancels an in-progress hold when the window loses focus', async () => {
    vi.useFakeTimers();
    const onClear = vi.fn();
    await render({ onClear });

    await act(async () => moreActions().click());
    const clear = buttons().find((b) => b.textContent?.includes('Hold to clear history'))!;

    await act(async () => {
      clear.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
      window.dispatchEvent(new Event('blur'));
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(onClear).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('cancels an in-progress hold on Escape', async () => {
    vi.useFakeTimers();
    const onClear = vi.fn();
    await render({ onClear });

    await act(async () => moreActions().click());
    const clear = buttons().find((b) => b.textContent?.includes('Hold to clear history'))!;

    await act(async () => {
      clear.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(onClear).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('arms a discrete-click confirm state instead of clearing immediately', async () => {
    vi.useFakeTimers();
    const onClear = vi.fn();
    await render({ onClear });

    await act(async () => moreActions().click());
    const clear = buttons().find((b) => b.textContent?.includes('Hold to clear history'))!;

    await act(async () => {
      clear.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(50);
      clear.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });

    expect(onClear).not.toHaveBeenCalled();
    expect(clear.textContent).toContain('Click again to clear history');
    vi.useRealTimers();
  });

  it('clears history on a second discrete click while armed', async () => {
    vi.useFakeTimers();
    const onClear = vi.fn();
    await render({ onClear });

    await act(async () => moreActions().click());
    const clear = buttons().find((b) => b.textContent?.includes('Hold to clear history'))!;

    await act(async () => {
      clear.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(50);
      clear.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    expect(onClear).not.toHaveBeenCalled();

    await act(async () => {
      clear.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(50);
      clear.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    expect(onClear).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('auto-disarms the discrete-click confirm state after the timeout', async () => {
    vi.useFakeTimers();
    const onClear = vi.fn();
    await render({ onClear });

    await act(async () => moreActions().click());
    const clear = buttons().find((b) => b.textContent?.includes('Hold to clear history'))!;

    await act(async () => {
      clear.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(50);
      clear.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    expect(clear.textContent).toContain('Click again to clear history');

    await act(async () => {
      vi.advanceTimersByTime(4000);
    });
    expect(clear.textContent).toContain('Hold to clear history');

    // A subsequent quick click re-arms rather than committing, since the
    // earlier arm expired.
    await act(async () => {
      clear.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(50);
      clear.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    expect(onClear).not.toHaveBeenCalled();
    expect(clear.textContent).toContain('Click again to clear history');
    vi.useRealTimers();
  });

  it('closes the export menu and returns focus to the ··· trigger after a completed hold', async () => {
    vi.useFakeTimers();
    const onClear = vi.fn();
    await render({ onClear });

    await act(async () => moreActions().click());
    const clear = buttons().find((b) => b.textContent?.includes('Hold to clear history'))!;

    await act(async () => {
      clear.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, isPrimary: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(1200);
    });
    expect(onClear).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(moreActions());
    vi.useRealTimers();
  });

  it('clears history via a held Space key, and cancels a keyboard hold on Escape', async () => {
    vi.useFakeTimers();
    const onClear = vi.fn();
    await render({ onClear });

    await act(async () => moreActions().click());
    const clear = buttons().find((b) => b.textContent?.includes('Hold to clear history'))!;

    // A held Space key commits after the full duration, same as a pointer hold.
    await act(async () => {
      clear.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(1200);
    });
    expect(onClear).toHaveBeenCalledOnce();

    // The completed hold above closed the menu; reopen it to hold again and
    // interrupt this one with Escape partway through.
    await act(async () => moreActions().click());
    const clearAgain = buttons().find((b) => b.textContent?.includes('Hold to clear history'))!;
    await act(async () => {
      clearAgain.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(onClear).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('focuses the search box when the focus token changes', async () => {
    await render();
    await render({ focusSearchToken: 1 });
    expect(document.activeElement).toBe(searchInput());
    expect(searchShell().dataset.expanded).toBe('true');
  });

  it('keeps search visible and keyboard reachable', async () => {
    await render();
    expect(searchShell().dataset.expanded).toBe('true');
    expect(searchInput().tabIndex).toBe(0);
  });

  it('keeps a non-empty query visible', async () => {
    await render();
    await type('tauri');

    expect(searchShell().dataset.expanded).toBe('true');
    expect(searchInput().value).toBe('tauri');
    expect(cardText()).toHaveLength(1);
  });

  it('Escape clears the current search without hiding the control', async () => {
    await render();
    await type('tauri');

    await act(async () => {
      searchInput().dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
      }));
    });
    expect(searchInput().value).toBe('');
    expect(searchShell().dataset.expanded).toBe('true');
    expect(cardText()).toHaveLength(3);
  });

  it('the clear control resets the active search', async () => {
    await render();
    await type('tauri');
    await act(async () => searchClose().click());
    expect(document.activeElement).toBe(searchInput());

    expect(searchInput().value).toBe('');
    expect(searchShell().dataset.expanded).toBe('true');
    expect(cardText()).toHaveLength(3);
  });

  it('uses an actions group and restores trigger focus on Escape', async () => {
    await render();
    const trigger = moreActions();
    await act(async () => trigger.click());
    const firstAction = document.querySelector(
      '[aria-label="Copy 3 shown as Markdown"]',
    ) as HTMLElement;
    firstAction.focus();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it.each([{ entries: ENTRIES }, { entries: [] }])('offers file transcription directly', async ({ entries }) => {
    const onTranscribeFile = vi.fn();
    await render({ entries, onTranscribeFile });
    expect(buttons().filter((button) => button.textContent === 'Transcribe file…')).toHaveLength(1);
    await act(async () => byText('Transcribe file…')!.click());
    expect(onTranscribeFile).toHaveBeenCalledOnce();
  });

  it('omits secondary row metadata and mode controls', async () => {
    await render({ entries: [entry({ id: 'raw', text: 'Delivered text.', rawText: 'um delivered text' })] });
    expect(container.querySelector('[data-testid="transcript-counts"]')).toBeNull();
    expect(container.textContent).not.toContain('Apply mode');
    expect(container.querySelector('.transcript-copy')).toBeNull();
  });
  describe('select to combine', () => {
    const selectionBar = () => container.querySelector('[data-testid="history-selection-bar"]') as HTMLElement | null;
    const barButton = (label: string) => Array.from(selectionBar()?.querySelectorAll('button') ?? []).find((b) => b.textContent === label) as HTMLButtonElement | undefined;
    const cards = () => Array.from(container.querySelectorAll<HTMLElement>('article'));
    const cardFor = (text: string) => cards().find((card) => card.textContent?.includes(text))!;

    async function startSelecting() {
      await act(async () => moreActions().click());
      await act(async () => byText('Select transcripts to combine…')!.click());
    }

    it('is off until chosen from the overflow menu', async () => {
      await render();
      expect(selectionBar()).toBeNull();
      expect(container.querySelector('.transcript-select')).toBeNull();
      await startSelecting();
      expect(selectionBar()).not.toBeNull();
      expect(container.querySelectorAll('.transcript-select')).toHaveLength(3);
      expect(barButton('Copy combined')!.disabled).toBe(true);
      expect(selectionBar()!.textContent).toContain('Select transcripts');
    });

    it('toggles rows instead of copying and copies them oldest first as one block', async () => {
      const entries = [
        entry({ id: 'a', text: '  First take.  ', timestamp: Date.UTC(2026, 6, 18, 9) }),
        entry({ id: 'b', text: 'Unrelated note.', timestamp: Date.UTC(2026, 6, 18, 10) }),
        entry({ id: 'c', text: 'Second take.', timestamp: Date.UTC(2026, 6, 18, 11) }),
      ];
      await render({ entries });
      await startSelecting();
      // Click the newer one first: order follows time, not click order.
      await act(async () => cardFor('Second take.').click());
      await act(async () => cardFor('First take.').click());
      expect(writeText).not.toHaveBeenCalled();
      expect(cardFor('Second take.').dataset.selected).toBe('true');
      expect(cardFor('Unrelated note.').dataset.selected).toBe('false');
      expect(selectionBar()!.textContent).toContain('2 selected');

      await act(async () => barButton('Copy combined')!.click());
      expect(writeText).toHaveBeenCalledWith('First take.\n\nSecond take.');
      expect(selectionBar()!.textContent).toContain('Copied 2 transcripts as one block.');
    });

    it('toggles with Space from the keyboard and from the checkbox', async () => {
      await render();
      await startSelecting();
      const card = cardFor('remember the invariant');
      await act(async () => {
        card.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      });
      expect(card.dataset.selected).toBe('true');
      expect(card.getAttribute('aria-label')).toContain('selected. Press Space to deselect');
      const box = cardFor('imported meeting audio').querySelector('input.transcript-select') as HTMLInputElement;
      await act(async () => box.click());
      expect(box.checked).toBe(true);
      expect(selectionBar()!.textContent).toContain('2 selected');
      expect(writeText).not.toHaveBeenCalled();
    });

    it('copies the selection as Markdown in the export order (newest first)', async () => {
      await render();
      await startSelecting();
      await act(async () => barButton('Select all 3 shown')!.click());
      await act(async () => barButton('Copy as Markdown')!.click());
      const markdown = writeText.mock.calls[0][0] as string;
      expect(markdown).toContain('# Murmur transcript history');
      expect(markdown).toContain('imported meeting audio');
      expect(markdown.indexOf('remember the invariant')).toBeLessThan(markdown.indexOf('ship the Tauri release notes'));
    });

    it('counts only rows still shown after a search narrows the list', async () => {
      await render();
      await startSelecting();
      await act(async () => barButton('Select all 3 shown')!.click());
      expect(selectionBar()!.textContent).toContain('3 selected');
      await type('tauri');
      expect(selectionBar()!.textContent).toContain('1 selected');
      await act(async () => barButton('Copy combined')!.click());
      expect(writeText).toHaveBeenCalledWith('ship the Tauri release notes');
    });

    it('hides row actions while selecting and restores copy-on-click after Done', async () => {
      await render();
      await startSelecting();
      expect(container.querySelector<HTMLElement>('.transcript-actions')!.hidden).toBe(true);
      await act(async () => cardFor('remember the invariant').click());
      await act(async () => barButton('Done')!.click());
      expect(selectionBar()).toBeNull();
      expect(container.querySelector<HTMLElement>('.transcript-actions')!.hidden).toBe(false);
      await act(async () => cardFor('remember the invariant').click());
      expect(writeText).toHaveBeenCalledWith('remember the invariant');
      // Re-entering starts from an empty selection.
      await startSelecting();
      expect(selectionBar()!.textContent).toContain('Select transcripts');
    });

    it('leaves selection mode with Escape on a row', async () => {
      await render();
      await startSelecting();
      await act(async () => {
        cards()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(selectionBar()).toBeNull();
    });

    it('reports a clipboard failure in the bar', async () => {
      writeText.mockRejectedValueOnce(new Error('denied'));
      await render();
      await startSelecting();
      await act(async () => cards()[0].click());
      await act(async () => barButton('Copy combined')!.click());
      expect(selectionBar()!.textContent).toContain('Could not copy to the clipboard.');
    });
  });
});
