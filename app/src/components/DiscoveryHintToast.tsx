import { Timer } from 'lucide-react';
import type { DiscoveryHintId } from '../lib/discovery';
import { NoticeDismiss, NoticeGlyph } from './ui/Notice';

// One line: what happened, then where to fix it.
const HINTS: Record<DiscoveryHintId, { title: string; action: string }> = {
  double_tap_timing: {
    title: 'Double-tap was too slow',
    action: 'Timing settings',
  },
};

interface DiscoveryHintToastProps {
  hint: DiscoveryHintId;
  onAction: (hint: DiscoveryHintId) => void;
  onDismiss: (hint: DiscoveryHintId) => void;
}

export function DiscoveryHintToast({ hint, onAction, onDismiss }: DiscoveryHintToastProps) {
  const content = HINTS[hint];
  return (
    <aside className="discovery-hint ui-notice" data-tone="neutral" aria-labelledby="discovery-hint-title" aria-live="polite">
      <NoticeGlyph><Timer strokeWidth={1.8} /></NoticeGlyph>
      <p id="discovery-hint-title" className="ui-notice-text">{content.title}</p>
      <button type="button" onClick={() => onAction(hint)} className="ui-notice-action">{content.action}</button>
      <NoticeDismiss label={`Dismiss ${content.title}`} onClick={() => onDismiss(hint)} />
    </aside>
  );
}
