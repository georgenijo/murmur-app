import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { useMeetings } from '../../lib/hooks/useMeetings';
import { IDLE_MEETING_STATUS, type MeetingDetail, type MeetingSegment } from '../../lib/meetings';
import { MeetingReviewWorkspace } from './MeetingReviewWorkspace';
import type { MeetingAudioController } from '../../lib/hooks/useMeetingAudio';

const segments: MeetingSegment[] = [
  { id: 11, sessionId: 'meeting', speaker: 'me', remoteSpeakerId: null, sequence: 0, startMs: 1_000, endMs: 2_000, status: 'final', text: 'Raw evidence', audioAvailable: false, errorCode: null },
  { id: 12, sessionId: 'meeting', speaker: 'them', remoteSpeakerId: 1, sequence: 0, startMs: 2_000, endMs: 3_000, status: 'final', text: 'Remote evidence', audioAvailable: false, errorCode: null },
  { id: 13, sessionId: 'meeting', speaker: 'them', remoteSpeakerId: null, sequence: 1, startMs: 3_000, endMs: 4_000, status: 'final', text: 'Uncertain evidence', audioAvailable: false, errorCode: null },
];

const detail: MeetingDetail = {
  session: { id: 'meeting', title: null, titleSource: null, attendees: [], startedAtMs: 1, endedAtMs: 2, status: 'complete', modelName: 'base.en', language: 'en', smartPunctuation: true, retainAudio: false, durationMs: 1_000, segmentCount: 1, preview: 'Raw evidence', errorCode: null },
  segments,
  labels: { me: 'George', them: 'Team' },
  remoteSpeakers: [{ speakerId: 1, label: 'Casey' }],
  generated: { revision: 2, document: { schema: 'murmur.meeting-review.v1', summary: { key: 'summary', text: 'Generated', sourceSegmentIds: [11] }, decisions: [], actionItems: [], openQuestions: [] } },
  review: { revision: 1, basedOnGeneratedRevision: 1, document: { schema: 'murmur.meeting-review.v1', summary: { key: 'summary', text: 'Reviewed', sourceSegmentIds: [11] }, decisions: [], actionItems: [], openQuestions: [] } },
  activeDocument: { schema: 'murmur.meeting-review.v1', summary: { key: 'summary', text: 'Reviewed', sourceSegmentIds: [11] }, decisions: [], actionItems: [], openQuestions: [] },
  activeOrigin: 'reviewed',
};

function controller(overrides: Partial<ReturnType<typeof useMeetings>> = {}): ReturnType<typeof useMeetings> {
  return {
    detail,
    status: IDLE_MEETING_STATUS,
    saveMetadata: vi.fn().mockResolvedValue(true),
    saveReview: vi.fn().mockResolvedValue(true),
    copy: vi.fn().mockResolvedValue(true),
    copyTranscript: vi.fn().mockResolvedValue(true),
    exportReview: vi.fn().mockResolvedValue('/tmp/review.md'),
    previewBundle: vi.fn().mockResolvedValue({ audioSegments: 3, audioBytes: 3 * 1024 * 1024, unavailableSegments: 0, maxAudioBytes: 2 * 1024 * 1024 * 1024 }),
    exportBundle: vi.fn().mockResolvedValue({ path: '/tmp/meeting.zip', receipt: { bytes: 10, includedSegments: 3, omittedSegments: 0 } }),
    renameRemoteSpeaker: vi.fn().mockResolvedValue(true),
    ...overrides,
  } as unknown as ReturnType<typeof useMeetings>;
}

function audioController(overrides: Partial<MeetingAudioController> = {}): MeetingAudioController {
  return {
    status: 'ready',
    unavailableReason: null,
    error: null,
    durationMs: 4_000,
    positionMs: 0,
    channel: 'all',
    playAll: vi.fn(),
    playSegment: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    seek: vi.fn(),
    setChannel: vi.fn(),
    invalidate: vi.fn(),
    retry: vi.fn(),
    ...overrides,
  };
}

describe('MeetingReviewWorkspace', () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('saves a manual title and attendees without changing the review', async () => {
    const saveMetadata = vi.fn().mockResolvedValue(true);
    const saveReview = vi.fn();
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ saveMetadata, saveReview })} segments={segments} captureBusy={false} onNotice={() => {}} />));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Name this meeting"]')?.click());
    const title = container.querySelector<HTMLInputElement>('form[aria-label="Name meeting"] input');
    const attendees = container.querySelector<HTMLTextAreaElement>('form[aria-label="Name meeting"] textarea');
    if (!title || !attendees) throw new Error('Missing meeting metadata fields');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(title, '  Planning session  ');
      title.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(attendees, 'Alex\n\n Casey ');
      attendees.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Save details')?.click());
    expect(saveMetadata).toHaveBeenCalledWith({ sessionId: 'meeting', title: 'Planning session', attendees: ['Alex', 'Casey'] });
    expect(saveReview).not.toHaveBeenCalled();
  });

  it('keeps naming input after a failed save and clears it when selecting another meeting', async () => {
    const saveMetadata = vi.fn().mockResolvedValue(false);
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ saveMetadata })} segments={segments} captureBusy={false} onNotice={() => {}} />));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Name this meeting"]')?.click());
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Save details')?.click());
    expect(container.querySelector('form[aria-label="Name meeting"]')).not.toBeNull();
    const other: MeetingDetail = { ...detail, session: { ...detail.session, id: 'other', title: 'Other meeting', titleSource: 'manual' } };
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ detail: other, saveMetadata })} segments={segments} captureBusy={false} onNotice={() => {}} />));
    expect(container.querySelector('form[aria-label="Name meeting"]')).toBeNull();
    expect(container.textContent).toContain('Other meeting');
  });

  it('returns keyboard focus to the meeting title when exiting inline naming', async () => {
    const saveMetadata = vi.fn();
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ saveMetadata })} segments={segments} captureBusy={false} onNotice={() => {}} />));
    const rename = () => container.querySelector<HTMLButtonElement>('.meeting-detail-title')!;
    await act(async () => rename().click());
    const title = container.querySelector<HTMLInputElement>('form[aria-label="Name meeting"] input')!;
    expect(document.activeElement).toBe(title);
    await act(async () => title.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.activeElement).toBe(rename());
    expect(saveMetadata).not.toHaveBeenCalled();
  });

  const click = async (label: string) => {
    const element = [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"], [role="menuitemcheckbox"]')].find((candidate) => (candidate.textContent?.trim() || candidate.getAttribute('aria-label')) === label);
    if (!element) throw new Error(`Missing action: ${label}`);
    await act(async () => element.click());
  };
  const openExport = () => click('Export');

  it('keeps captions guidance in the menu even when the save dialog is cancelled', async () => {
    const meetings = controller();
    const onNotice = vi.fn();
    await act(async () => root.render(<MeetingReviewWorkspace meetings={meetings} segments={segments} captureBusy={false} onNotice={onNotice} />));
    await openExport();
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('One caption per recorded speech segment');
    await click('WebVTT (.vtt)');
    expect(meetings.exportReview).toHaveBeenCalledWith('meeting', 1, 'vtt');
    expect(onNotice).toHaveBeenCalledWith('Meeting captions exported as vtt.');
    expect(container.textContent).not.toContain('One caption per recorded speech segment');

    vi.mocked(meetings.exportReview).mockResolvedValueOnce(null);
    onNotice.mockClear();
    await openExport();
    await click('SubRip (.srt)');
    expect(onNotice).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('One caption per recorded speech segment');
    await click('Copy transcript');
    expect(meetings.copy).not.toHaveBeenCalled();
    expect(meetings.copyTranscript).toHaveBeenCalledWith(
      '[0:01] George: Raw evidence\n[0:02] Casey: Remote evidence\n[0:03] Team: Uncertain evidence\n',
    );
  });

  it('opens naming and speaker editing from the More menu', async () => {
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller()} segments={segments} captureBusy={false} onNotice={() => {}} />));
    await act(async () => container.querySelector<HTMLButtonElement>('.meeting-more')!.click());
    await click('Rename…');
    expect(container.querySelector('form[aria-label="Name meeting"]')).not.toBeNull();
    await click('Cancel naming');
    await act(async () => container.querySelector<HTMLButtonElement>('.meeting-more')!.click());
    await click('Edit speakers…');
    expect(container.querySelector<HTMLDetailsElement>('.meeting-speakers')?.open).toBe(true);
  });

  describe('Speakers popover', () => {
    const renderOpen = async (meetings = controller()) => {
      await act(async () => root.render(<MeetingReviewWorkspace meetings={meetings} segments={segments} captureBusy={false} onNotice={() => {}} />));
      const details = container.querySelector<HTMLDetailsElement>('.meeting-speakers')!;
      await act(async () => { details.querySelector('summary')!.click(); });
      expect(details.open).toBe(true);
      return details;
    };

    it('keeps the summary on saved labels through drafts, a failed save, and Cancel', async () => {
      const saved = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
      const meetings = controller({ saveReview: saved });
      const popover = await renderOpen(meetings);
      const summary = popover.querySelector('summary')!;
      const me = popover.querySelector<HTMLInputElement>('[aria-label="Me speaker label"]')!;
      const remote = popover.querySelector<HTMLInputElement>('[aria-label="Remote speaker 1 label"]')!;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      const type = (input: HTMLInputElement, value: string) => act(async () => {
        setValue.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await type(me, 'Host draft');
      await type(remote, 'Guest draft');
      expect(summary.textContent).toBe('Speakers: George, Team, Casey');
      await click('Save labels');
      expect(popover.open).toBe(true);
      expect(summary.textContent).toBe('Speakers: George, Team, Casey');
      await act(async () => popover.querySelector<HTMLButtonElement>('[aria-label="Cancel speaker editing"]')!.click());
      expect(popover.open).toBe(false);
      expect(summary.textContent).toBe('Speakers: George, Team, Casey');
      await act(async () => summary.click());
      expect(me.value).toBe('George');
      expect(remote.value).toBe('Casey');
      await type(me, 'Synthetic host');
      await click('Save labels');
      expect(saved).toHaveBeenLastCalledWith(expect.objectContaining({ labels: { me: 'Synthetic host', them: 'Team' } }));
      await act(async () => root.render(<MeetingReviewWorkspace meetings={{ ...meetings, detail: { ...detail, labels: { me: 'Synthetic host', them: 'Team' } } }} segments={segments} captureBusy={false} onNotice={() => {}} />));
      expect(summary.textContent).toBe('Speakers: Synthetic host, Team, Casey');
    });

    it('closes on Escape and returns focus to the summary', async () => {
      const details = await renderOpen();
      await act(async () => details.querySelector('input')!.focus());
      await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      expect(details.open).toBe(false);
      expect(document.activeElement).toBe(details.querySelector('summary'));
    });

    it('closes on a press outside, but not inside, the panel', async () => {
      const details = await renderOpen();
      await act(async () => { details.querySelector('input')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
      expect(details.open).toBe(true);
      await act(async () => { container.querySelector('.meeting-transcript-row')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
      expect(details.open).toBe(false);
    });

    it('closes after labels are saved, and stays open when the save fails', async () => {
      const saveReview = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
      const details = await renderOpen(controller({ saveReview }));
      const save = [...details.querySelectorAll('button')].find((button) => button.textContent === 'Save labels')!;
      await act(async () => save.click());
      expect(details.open).toBe(true);
      await act(async () => save.click());
      expect(details.open).toBe(false);
      expect(document.activeElement).toBe(details.querySelector('summary'));
    });
  });

  it('copies the selected format from the Copy as submenu', async () => {
    const meetings = controller();
    await act(async () => root.render(<MeetingReviewWorkspace meetings={meetings} segments={segments} captureBusy={false} onNotice={() => {}} />));
    await act(async () => container.querySelector<HTMLButtonElement>('.meeting-more')!.click());
    await click('Copy as');
    await click('JSON');
    expect(meetings.copy).toHaveBeenCalledWith('meeting', 'json');
  });

  it('blocks caption formats during capture while keeping transcript copy and export available', async () => {
    const meetings = controller({ detail: { ...detail, session: { ...detail.session, status: 'active' } } });
    await act(async () => root.render(<MeetingReviewWorkspace meetings={meetings} segments={segments} captureBusy onNotice={() => {}} />));
    expect(container.querySelector('.meeting-more')).toBeNull();
    await click('Copy transcript');
    expect(meetings.copyTranscript).toHaveBeenCalledTimes(1);
    await openExport();
    const captions = [...document.querySelectorAll('[role="menuitem"]')].filter((item) => ['SubRip (.srt)', 'WebVTT (.vtt)'].includes(item.textContent ?? ''));
    expect(captions).toHaveLength(2);
    expect(captions.every((item) => item.getAttribute('aria-disabled') === 'true')).toBe(true);
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('Captions are available when this meeting finishes.');
    expect(container.textContent).not.toContain('Captions are available');
    await click('Plain text');
    expect(meetings.exportReview).toHaveBeenCalledWith('meeting', 1, 'text');
  });

  const retainedDetail: MeetingDetail = { ...detail, session: { ...detail.session, retainAudio: true } };

  it('hides the with-audio export when audio was not retained', async () => {
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller()} segments={segments} captureBusy={false} onNotice={() => {}} />));
    expect(container.textContent).toContain("Audio wasn't kept for this meeting. Keep meeting audio is in Settings › Meetings.");
    await openExport();
    expect(document.querySelector('[role="menu"]')?.textContent).not.toContain('Export with audio…');
  });

  it('shows the bundle size before saving, then exports the selected format with audio', async () => {
    const meetings = controller({ detail: retainedDetail });
    const onNotice = vi.fn();
    await act(async () => root.render(<MeetingReviewWorkspace meetings={meetings} segments={segments} captureBusy={false} onNotice={onNotice} />));
    await openExport();
    await click('Export with audio…');
    expect(meetings.previewBundle).toHaveBeenCalledWith('meeting');
    expect(meetings.exportBundle).not.toHaveBeenCalled();
    expect(container.textContent).toContain('3 audio segments (3.0 MB)');
    const format = container.querySelector<HTMLSelectElement>('[aria-label="Meeting audio bundle format"]')!;
    await act(async () => { format.value = 'vtt'; format.dispatchEvent(new Event('change', { bubbles: true })); });
    await click('Choose location…');
    expect(meetings.exportBundle).toHaveBeenCalledWith('meeting', 1, 'vtt');
    expect(onNotice).toHaveBeenCalledWith('Meeting exported with 3 audio segments.');
    expect(container.querySelector('[aria-label="Export with audio"]')).toBeNull();
  });

  it('warns that unavailable audio is left out and reports it after saving', async () => {
    const meetings = controller({
      detail: retainedDetail,
      previewBundle: vi.fn().mockResolvedValue({ audioSegments: 2, audioBytes: 2048, unavailableSegments: 1, maxAudioBytes: 4096 }),
      exportBundle: vi.fn().mockResolvedValue({ path: '/tmp/meeting.zip', receipt: { bytes: 10, includedSegments: 2, omittedSegments: 1 } }),
    });
    const onNotice = vi.fn();
    await act(async () => root.render(<MeetingReviewWorkspace meetings={meetings} segments={segments} captureBusy={false} onNotice={onNotice} />));
    await openExport();
    await click('Export with audio…');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('1 retained audio segments are missing');
    await click('Choose location…');
    expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('1 unavailable segments are listed in manifest.json'));
  });

  it('blocks a bundle over the size limit and lets the user cancel', async () => {
    const meetings = controller({
      detail: retainedDetail,
      previewBundle: vi.fn().mockResolvedValue({ audioSegments: 9, audioBytes: 5000, unavailableSegments: 0, maxAudioBytes: 4096 }),
    });
    await act(async () => root.render(<MeetingReviewWorkspace meetings={meetings} segments={segments} captureBusy={false} onNotice={() => {}} />));
    await openExport();
    await click('Export with audio…');
    const choose = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Choose location…');
    expect(choose?.disabled).toBe(true);
    await click('Cancel');
    expect(container.querySelector('[aria-label="Export with audio"]')).toBeNull();
    expect(meetings.exportBundle).not.toHaveBeenCalled();
  });

  it('keeps with-audio export unavailable while capture is busy or the meeting is active', async () => {
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ detail: retainedDetail })} segments={segments} captureBusy onNotice={() => {}} />));
    await openExport();
    expect([...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === 'Export with audio…')?.getAttribute('aria-disabled')).toBe('true');
  });

  it('does not talk about audio retention for a failed meeting that captured nothing', async () => {
    const failed: MeetingDetail = { ...detail, session: { ...detail.session, status: 'failed', errorCode: 'capture_failed' }, segments: [] };
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ detail: failed })} segments={[]} captureBusy={false} onNotice={() => {}} />));
    expect(container.textContent).not.toContain("Audio wasn't kept");
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ detail: failed })} segments={segments} captureBusy={false} onNotice={() => {}} />));
    expect(container.textContent).toContain("Audio wasn't kept");
  });

  it('omits playback controls and explains audio retention for transcript-only meetings', async () => {
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller()} segments={segments} captureBusy={false} onNotice={() => {}} />));

    expect(container.querySelector('[aria-label="Meeting audio playback"]')).toBeNull();
    expect(container.textContent).toContain("Audio wasn't kept for this meeting. Keep meeting audio is in Settings › Meetings.");
    expect(container.querySelector('[aria-label^="Play segment at"]')).toBeNull();
  });

  it('plays a retained segment from its global offset and canonical channel', async () => {
    const retainedSegments = segments.map((segment) => ({ ...segment, audioAvailable: true }));
    const retainedDetail: MeetingDetail = {
      ...detail,
      session: { ...detail.session, retainAudio: true, durationMs: 4_000 },
      segments: retainedSegments,
    };
    const audio = audioController();
    await act(async () => root.render(
      <MeetingReviewWorkspace
        meetings={controller({ detail: retainedDetail })}
        segments={retainedSegments}
        captureBusy={false}
        meetingAudio={audio}
        onNotice={() => {}}
      />,
    ));

    const themSegment = container.querySelector<HTMLButtonElement>(
      '[aria-label="Play segment at 0:02, Them channel"]',
    );
    await act(async () => themSegment?.click());
    expect(audio.playSegment).toHaveBeenCalledWith({ speaker: 'them', startMs: 2_000 });
    const play = container.querySelector<HTMLButtonElement>('[aria-label="Play"]');
    await act(async () => play?.click());
    expect(audio.play).toHaveBeenCalledOnce();

    const channel = container.querySelector<HTMLSelectElement>('[aria-label="Playback channel"]');
    if (!channel) throw new Error('Missing playback channel control');
    await act(async () => {
      channel.value = 'me';
      channel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(audio.setChannel).toHaveBeenCalledWith('me');

    const position = container.querySelector<HTMLInputElement>('[aria-label="Playback position"]');
    expect(position?.getAttribute('aria-valuetext')).toBe('0:00 of 0:04');
    if (!position) throw new Error('Missing playback position control');
    const setRangeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setRangeValue) throw new Error('Missing native range setter');
    await act(async () => {
      setRangeValue.call(position, '1500');
      position.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(audio.seek).toHaveBeenCalledWith(1_500);
  });

  it('disables retained-audio playback while another capture path is busy', async () => {
    const retainedSegments = segments.map((segment) => ({ ...segment, audioAvailable: true }));
    const retainedDetail: MeetingDetail = {
      ...detail,
      session: { ...detail.session, retainAudio: true, durationMs: 4_000 },
      segments: retainedSegments,
    };
    await act(async () => root.render(
      <MeetingReviewWorkspace
        meetings={controller({ detail: retainedDetail })}
        segments={retainedSegments}
        captureBusy
        meetingAudio={audioController()}
        onNotice={() => {}}
      />,
    ));

    expect(container.textContent).toContain('Playback is paused while Murmur records or processes a request.');
    expect(container.querySelector<HTMLButtonElement>('[aria-label^="Play segment at"]')?.disabled).toBe(true);
    expect([...container.querySelectorAll<HTMLButtonElement>('[aria-label="Meeting audio playback"] button')]
      .every((button) => button.disabled)).toBe(true);
  });

  it('keeps Pause available while retained audio is buffering', async () => {
    const retainedSegments = segments.map((segment) => ({ ...segment, audioAvailable: true }));
    const retainedDetail: MeetingDetail = {
      ...detail,
      session: { ...detail.session, retainAudio: true, durationMs: 4_000 },
      segments: retainedSegments,
    };
    const pause = vi.fn();
    await act(async () => root.render(
      <MeetingReviewWorkspace
        meetings={controller({ detail: retainedDetail })}
        segments={retainedSegments}
        captureBusy={false}
        meetingAudio={audioController({ status: 'buffering', pause })}
        onNotice={() => {}}
      />,
    ));

    const pauseButton = container.querySelector<HTMLButtonElement>('button[aria-label="Pause"]');
    expect(pauseButton?.disabled).toBe(false);
    await act(async () => pauseButton?.click());
    expect(pause).toHaveBeenCalledOnce();
  });

  it('offers an explicit retry after retained audio playback fails', async () => {
    const retainedDetail: MeetingDetail = {
      ...detail,
      session: { ...detail.session, retainAudio: true, durationMs: 4_000 },
    };
    const retryAudio = vi.fn();
    await act(async () => root.render(
      <MeetingReviewWorkspace
        meetings={controller({ detail: retainedDetail })}
        segments={segments}
        captureBusy={false}
        meetingAudio={audioController({ status: 'error', error: 'Playback safety checks are unavailable.', retry: retryAudio })}
        onNotice={() => {}}
      />,
    ));

    const retry = [...container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Try again',
    );
    expect(retry?.disabled).toBe(false);
    await act(async () => retry?.click());
    expect(retryAudio).toHaveBeenCalledOnce();
  });

  it('hides speaker echoes behind a toggle and keeps genuine overlapping speech', async () => {
    const withEcho: MeetingSegment[] = [
      ...segments,
      { id: 14, sessionId: 'meeting', speaker: 'me', remoteSpeakerId: null, sequence: 1, startMs: 2_100, endMs: 3_100, status: 'final', text: 'Echoed evidence', audioAvailable: false, errorCode: null, echoOfSegmentId: 12 },
      { id: 15, sessionId: 'meeting', speaker: 'me', remoteSpeakerId: null, sequence: 2, startMs: 2_200, endMs: 3_200, status: 'final', text: 'Overlapping reply', audioAvailable: false, errorCode: null, echoOfSegmentId: null },
    ];
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller()} segments={withEcho} captureBusy={false} onNotice={() => {}} />));
    const transcript = () => container.querySelector('.meeting-transcript')!;
    expect(transcript().textContent).not.toContain('Echoed evidence');
    expect(transcript().textContent).toContain('Overlapping reply');
    expect(transcript().querySelectorAll('.meeting-transcript-row')).toHaveLength(4);
    const toggle = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Show 1 speaker echo')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    await act(async () => toggle.click());
    expect(transcript().textContent).toContain('Echoed evidence');
    expect(transcript().querySelectorAll('.meeting-transcript-row')).toHaveLength(5);
    const echoRow = container.querySelector('#meeting-segment-14')!;
    expect(echoRow.getAttribute('data-echo')).toBe('true');
    expect(echoRow.getAttribute('aria-label')).toContain('speaker echo');
    expect(container.querySelector('#meeting-segment-15')!.hasAttribute('data-echo')).toBe(false);
    expect(toggle.textContent).toBe('Hide 1 speaker echo');

    await act(async () => toggle.click());
    expect(transcript().textContent).not.toContain('Echoed evidence');
  });

  it('reads one speaker\'s consecutive lines as a paragraph under one label', async () => {
    const turn: MeetingSegment[] = [
      { id: 31, sessionId: 'meeting', speaker: 'me', remoteSpeakerId: null, sequence: 0, startMs: 1_000, endMs: 5_000, status: 'final', text: 'First line.', audioAvailable: true, errorCode: null },
      { id: 32, sessionId: 'meeting', speaker: 'me', remoteSpeakerId: null, sequence: 1, startMs: 6_000, endMs: 9_000, status: 'final', text: 'Second line.', audioAvailable: true, errorCode: null },
      { id: 33, sessionId: 'meeting', speaker: 'them', remoteSpeakerId: null, sequence: 0, startMs: 10_000, endMs: 12_000, status: 'final', text: 'A reply.', audioAvailable: true, errorCode: null },
    ];
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller()} segments={turn} captureBusy={false} onNotice={() => {}} />));
    const [first, second, third] = ['#meeting-segment-31', '#meeting-segment-32', '#meeting-segment-33'].map((id) => container.querySelector(id)!);
    expect(first.hasAttribute('data-continues')).toBe(false);
    expect(second.getAttribute('data-continues')).toBe('true');
    expect(third.hasAttribute('data-continues')).toBe(false);
    // The continuation shows no label of its own but keeps its full accessible name.
    expect(second.querySelector('.meeting-transcript-speaker')?.textContent).toBe('');
    expect(second.querySelector('.meeting-transcript-speaker')?.getAttribute('aria-hidden')).toBe('true');
    expect(second.getAttribute('aria-label')).toBe(first.getAttribute('aria-label')!.replace('0:01', '0:06'));
    expect(first.querySelector('.meeting-transcript-speaker')?.textContent).not.toBe('');
    expect(third.querySelector('.meeting-transcript-speaker')?.textContent).not.toBe('');
    expect(first.querySelector('.meeting-transcript-time')?.textContent).toBe('0:01');
    expect(second.querySelector('.meeting-transcript-time')?.textContent).toBe('');
  });

  it('saves labels without turning the generated draft into a reviewed snapshot', async () => {
    const saveReview = vi.fn().mockResolvedValue(true);
    const generatedOnly = { ...detail, review: null, activeDocument: detail.generated!.document, activeOrigin: 'generated' as const };
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ detail: generatedOnly, saveReview })} segments={segments} captureBusy={false} onNotice={() => {}} />));

    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Save labels')!.click());

    expect(saveReview).toHaveBeenCalledWith({
      sessionId: 'meeting',
      expectedReviewRevision: null,
      base: { kind: 'labels_only' },
      labels: { me: 'George', them: 'Team' },
      document: null,
    });
  });

  it('shows resolved remote names, keeps uncertain Them fallback, and renames one session speaker', async () => {
    const renameRemoteSpeaker = vi.fn().mockResolvedValue(true);
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ renameRemoteSpeaker })} segments={segments} captureBusy={false} onNotice={() => {}} />));

    expect(container.querySelector('#meeting-segment-12')?.textContent).toContain('Casey');
    expect(container.querySelector('#meeting-segment-13')?.textContent).toContain('Team');
    const input = container.querySelector('[aria-label="Remote speaker 1 label"]') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'Alex');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const save = input.parentElement?.querySelector('button') as HTMLButtonElement;
    await act(async () => save.click());

    expect(renameRemoteSpeaker).toHaveBeenCalledWith('meeting', 1, 'Alex');
  });

  it('ignores a remote speaker save completion after switching meetings', async () => {
    let resolveRename: ((saved: boolean) => void) | undefined;
    const renameRemoteSpeaker = vi.fn(() => new Promise<boolean>((resolve) => {
      resolveRename = resolve;
    }));
    const onNotice = vi.fn();
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ renameRemoteSpeaker })} segments={segments} captureBusy={false} onNotice={onNotice} />));
    const firstMeetingInput = container.querySelector('[aria-label="Remote speaker 1 label"]') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(firstMeetingInput, 'Alex');
      firstMeetingInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => (firstMeetingInput.parentElement?.querySelector('button') as HTMLButtonElement).click());

    const nextDetail: MeetingDetail = {
      ...detail,
      session: { ...detail.session, id: 'next-meeting' },
      labels: { me: 'Morgan', them: 'Clients' },
      remoteSpeakers: [{ speakerId: 1, label: 'Taylor' }],
    };
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ detail: nextDetail, renameRemoteSpeaker })} segments={segments} captureBusy={false} onNotice={onNotice} />));
    const nextMeetingInput = container.querySelector('[aria-label="Remote speaker 1 label"]') as HTMLInputElement;
    await act(async () => {
      setValue.call(nextMeetingInput, 'Alex');
      nextMeetingInput.dispatchEvent(new Event('input', { bubbles: true }));
      resolveRename?.(true);
    });

    expect((container.querySelector('[aria-label="Remote speaker 1 label"]') as HTMLInputElement).value).toBe('Alex');
    expect(onNotice).not.toHaveBeenCalled();
  });

  it('ignores a channel label save completion after switching meetings', async () => {
    let resolveSave: ((saved: boolean) => void) | undefined;
    const saveReview = vi.fn(() => new Promise<boolean>((resolve) => {
      resolveSave = resolve;
    }));
    const onNotice = vi.fn();
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ saveReview })} segments={segments} captureBusy={false} onNotice={onNotice} />));
    const firstMeetingInput = container.querySelector('[aria-label="Me speaker label"]') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(firstMeetingInput, 'Alex');
      firstMeetingInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Save labels')!.click());

    const nextDetail: MeetingDetail = {
      ...detail,
      session: { ...detail.session, id: 'next-meeting' },
      labels: { me: 'Morgan', them: 'Clients' },
    };
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ detail: nextDetail, saveReview })} segments={segments} captureBusy={false} onNotice={onNotice} />));
    const nextMeetingInput = container.querySelector('[aria-label="Me speaker label"]') as HTMLInputElement;
    await act(async () => {
      setValue.call(nextMeetingInput, 'Alex');
      nextMeetingInput.dispatchEvent(new Event('input', { bubbles: true }));
      resolveSave?.(true);
    });

    expect((container.querySelector('[aria-label="Me speaker label"]') as HTMLInputElement).value).toBe('Alex');
    expect(onNotice).not.toHaveBeenCalled();
  });

  it('ignores a save from an earlier activation after switching away and back', async () => {
    let resolveRename: ((saved: boolean) => void) | undefined;
    const renameRemoteSpeaker = vi.fn(() => new Promise<boolean>((resolve) => {
      resolveRename = resolve;
    }));
    const onNotice = vi.fn();
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ renameRemoteSpeaker })} segments={segments} captureBusy={false} onNotice={onNotice} />));
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    const originalInput = container.querySelector('[aria-label="Remote speaker 1 label"]') as HTMLInputElement;
    await act(async () => {
      setValue.call(originalInput, 'Alex');
      originalInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => (originalInput.parentElement?.querySelector('button') as HTMLButtonElement).click());

    const otherDetail: MeetingDetail = {
      ...detail,
      session: { ...detail.session, id: 'other-meeting' },
      remoteSpeakers: [{ speakerId: 1, label: 'Taylor' }],
    };
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ detail: otherDetail, renameRemoteSpeaker })} segments={segments} captureBusy={false} onNotice={onNotice} />));
    await act(async () => root.render(<MeetingReviewWorkspace meetings={controller({ renameRemoteSpeaker })} segments={segments} captureBusy={false} onNotice={onNotice} />));
    const reactivatedInput = container.querySelector('[aria-label="Remote speaker 1 label"]') as HTMLInputElement;
    await act(async () => {
      setValue.call(reactivatedInput, 'Alex');
      reactivatedInput.dispatchEvent(new Event('input', { bubbles: true }));
      resolveRename?.(true);
    });

    expect((container.querySelector('[aria-label="Remote speaker 1 label"]') as HTMLInputElement).value).toBe('Alex');
    expect(onNotice).not.toHaveBeenCalled();
  });
});
