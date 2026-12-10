import { SheetMark } from './ui/Sheet';
import { defaultButtonKeyDown } from '../lib/defaultButton';
import { useState, useEffect } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { motion, useReducedMotion } from 'motion/react';
import { useDialogFocus } from '../lib/hooks/useDialogFocus';

interface AboutModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function AboutModal({ isOpen, onClose }: AboutModalProps) {
  return isOpen ? <AboutDialog onClose={onClose} /> : null;
}

function AboutDialog({ onClose }: Pick<AboutModalProps, 'onClose'>) {
  const dialogRef = useDialogFocus(onClose);
  const [version, setVersion] = useState<string>('…');
  const shouldReduceMotion = useReducedMotion();

  useEffect(() => {
    getVersion().then(setVersion).catch(() => setVersion('—'));
  }, []);

  return (
    <>
      {/* Backdrop */}
      <div
        className="dialog-backdrop sheet-backdrop fixed inset-0 z-50"
        onClick={onClose}
      />

      {/* Modal */}
      <div className="fixed inset-0 flex items-center justify-center z-50 pointer-events-none">
        <motion.div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="About Murmur" onKeyDown={defaultButtonKeyDown}
          initial={shouldReduceMotion ? false : { opacity: 0, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: shouldReduceMotion ? 0 : 0.16, ease: [0.23, 1, 0.32, 1] }}
          className="dialog-popover sheet about-dialog pointer-events-auto"
        >
          <SheetMark size="large" />
          <h2 className="sheet-title">Murmur</h2>
          <p className="sheet-detail">Version {version}</p>
          <p className="about-line">Private dictation and meeting transcription, kept on this Mac.</p>
          <p className="about-copyright">© 2026 Murmur</p>
          <div className="sheet-actions">
            <button type="button" onClick={onClose} data-default-button className="sheet-button sheet-primary">
              OK
            </button>
          </div>
        </motion.div>
      </div>
    </>
  );
}
