import { describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { buildConfigureOptions, cancelRecording, downloadModel, startRecording, stopRecording, transcribeFile } from './dictation';
import { DEFAULT_SETTINGS } from './settings';

describe('downloadModel', () => {
  it('asks for the resumable Core ML install only after opt-in', async () => {
    localStorage.setItem('dictation-settings', JSON.stringify(DEFAULT_SETTINGS));
    await downloadModel('parakeet-tdt-0.6b-v3-coreml', 'r1');
    expect(invoke).toHaveBeenLastCalledWith('download_model', { modelName: 'parakeet-tdt-0.6b-v3-coreml', requestId: 'r1' });
    localStorage.setItem('dictation-settings', JSON.stringify({ ...DEFAULT_SETTINGS, resumableCoremlInstall: true }));
    await downloadModel('parakeet-tdt-0.6b-v3-coreml', 'r2');
    expect(invoke).toHaveBeenLastCalledWith('download_model', { modelName: 'parakeet-tdt-0.6b-v3-coreml', requestId: 'r2', resumableCoreml: true });
    localStorage.clear();
    invoke.mockClear();
  });
});

describe('transcribeFile', () => {
  it('asks for a disk-backed import only after opt-in', async () => {
    localStorage.setItem('dictation-settings', JSON.stringify(DEFAULT_SETTINGS));
    await transcribeFile('/a.wav');
    expect(invoke).toHaveBeenLastCalledWith('transcribe_file', { filePath: '/a.wav' });
    localStorage.setItem('dictation-settings', JSON.stringify({ ...DEFAULT_SETTINGS, diskBackedImport: true }));
    await transcribeFile('/a.wav');
    expect(invoke).toHaveBeenLastCalledWith('transcribe_file', { filePath: '/a.wav', diskBacked: true });
    localStorage.clear();
    invoke.mockClear();
  });
});

describe('buildConfigureOptions', () => {
  it('sends the opt-in homophone tier to the recording configuration', () => {
    expect(buildConfigureOptions(DEFAULT_SETTINGS).homophoneContextEnabled).toBe(false);
    expect(buildConfigureOptions({ ...DEFAULT_SETTINGS, homophoneContextEnabled: true }).homophoneContextEnabled).toBe(true);
  });

  it('sends the faster meeting opening setting, off by default', () => {
    expect(buildConfigureOptions(DEFAULT_SETTINGS).meetingFastOpenEnabled).toBe(false);
    expect(buildConfigureOptions({ ...DEFAULT_SETTINGS, meetingFastOpenEnabled: true }).meetingFastOpenEnabled).toBe(true);
  });

  it('sends the experimental streaming pipeline setting, off by default', () => {
    expect(buildConfigureOptions(DEFAULT_SETTINGS).streamingPipelineEnabled).toBe(false);
    expect(buildConfigureOptions(DEFAULT_SETTINGS).incrementalVadEnabled).toBe(false);
    expect(buildConfigureOptions({ ...DEFAULT_SETTINGS, incrementalVadEnabled: true }).incrementalVadEnabled).toBe(true);
    expect(buildConfigureOptions(DEFAULT_SETTINGS).decodeDuringSpeechEnabled).toBe(false);
    expect(buildConfigureOptions({ ...DEFAULT_SETTINGS, decodeDuringSpeechEnabled: true }).decodeDuringSpeechEnabled).toBe(true);
    expect(buildConfigureOptions({ ...DEFAULT_SETTINGS, streamingPipelineEnabled: true }).streamingPipelineEnabled).toBe(true);
  });

  it('sends mute speakers while dictating, off by default', () => {
    expect(buildConfigureOptions(DEFAULT_SETTINGS).muteSpeakersWhileDictating).toBe(false);
    expect(buildConfigureOptions({ ...DEFAULT_SETTINGS, muteSpeakersWhileDictating: true }).muteSpeakersWhileDictating).toBe(true);
  });

  it('sends smart formatting and its independent per-app override to Rust', () => {
    const options = buildConfigureOptions({
      ...DEFAULT_SETTINGS,
      smartPunctuation: false,
      smartFormattingEnabled: true,
      smartDestinationEnabled: true,
      appProfiles: [
        {
          bundleId: 'com.apple.Terminal',
          label: 'Terminal',
          autoPasteOverride: null,
          cleanupOverride: null,
          smartFormattingOverride: false,
          cliFormattingOverride: true,
          writingStyle: 'code_technical',
          ideContextEnabled: false,
          ideProjectRoots: [],
        },
      ],
    });

    expect(options.smartFormattingEnabled).toBe(true);
    expect(options.smartDestinationEnabled).toBe(true);
    expect(options.smartPunctuation).toBe(false);
    expect(options.appProfiles?.[0].smartFormattingOverride).toBe(false);
    expect(options.appProfiles?.[0].writingStyle).toBe('code_technical');
  });
});

describe('cancelRecording', () => {
  it('scopes cancellation to an expected generation only when one is given', async () => {
    await cancelRecording();
    await cancelRecording(9);
    expect(invoke).toHaveBeenNthCalledWith(1, 'cancel_native_recording');
    expect(invoke).toHaveBeenNthCalledWith(2, 'cancel_native_recording', { expectedRecordingId: 9 });
  });
});

describe('startRecording gesture correlation', () => {
  it('carries only the originating keyboard token; a later toolbar call omits it', async () => {
    invoke.mockClear();
    await startRecording(undefined, 'toggle', null, '18446744073709551614');
    await startRecording();
    expect(invoke).toHaveBeenNthCalledWith(1, 'start_native_recording', {
      deviceName: null, smartAuto: null, origin: 'toggle', gestureToken: '18446744073709551614',
    });
    expect(invoke).toHaveBeenNthCalledWith(2, 'start_native_recording', {
      deviceName: null, smartAuto: null, origin: 'toggle',
    });
  });
});

describe('stopRecording', () => {
  it('sends the stop trigger explicitly and keeps legacy callers conservative', async () => {
    await stopRecording('toggle');
    expect(invoke).toHaveBeenLastCalledWith('stop_native_recording', { stopTrigger: 'toggle' });
    await stopRecording();
    expect(invoke).toHaveBeenLastCalledWith('stop_native_recording', { stopTrigger: 'other' });
  });
});
