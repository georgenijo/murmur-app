import type { ReactNode } from 'react';
import Markdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import { Gauge, Sparkles, Wrench, type LucideIcon } from 'lucide-react';
import { tidyReleaseNotes } from '../../lib/releaseNotes';

/** The app mark a macOS alert or About panel leads with. */
export function SheetMark({ size = 'small' }: { size?: 'small' | 'large' }) {
  return (
    <span className={`sheet-mark sheet-mark-${size}`} aria-hidden="true">
      <span className="home-brand-mark"><span /><span /><span /><span /></span>
    </span>
  );
}

/** Shared sheet header: app mark, one title, one quiet detail line. */
export function SheetHeader({ titleId, title, detail }: { titleId: string; title: ReactNode; detail?: ReactNode }) {
  return (
    <div className="sheet-header">
      <SheetMark />
      <div className="min-w-0">
        <h2 id={titleId} className="sheet-title">{title}</h2>
        {detail && <p className="sheet-detail">{detail}</p>}
      </div>
    </div>
  );
}

const sectionGlyphs: Array<[RegExp, LucideIcon]> = [
  [/feature|new|added/i, Sparkles],
  [/fix|bug/i, Wrench],
  [/perf|faster|speed/i, Gauge],
];

function headingText(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(headingText).join('');
  return '';
}

/** Category headings carry one neutral glyph; version headings stay plain. */
function NoteHeading({ level, children }: { level: 'h3' | 'h4'; children: ReactNode }) {
  const text = headingText(children);
  const isVersion = /^v?\d+\.\d+\.\d+/.test(text.trim());
  const Glyph = isVersion ? null : sectionGlyphs.find(([pattern]) => pattern.test(text))?.[1] ?? null;
  const Tag = level;
  return (
    <Tag className={isVersion ? 'release-version' : 'release-section'}>
      {!isVersion && (Glyph
        ? <Glyph className="release-glyph" aria-hidden="true" />
        : <span className="release-glyph release-glyph-dot" aria-hidden="true" />)}
      {children}
    </Tag>
  );
}

/** Release notes as glanceable groups: glyph + category, short items beneath. */
export function ReleaseNotes({ notes }: { notes: string }) {
  const grouped = /^# v\d+\.\d+\.\d+\s*$/m.test(notes);
  const section = grouped ? 'h4' : 'h3';
  return (
    <div className="release-notes">
      <Markdown rehypePlugins={[rehypeSanitize]} components={{
        h1: ({ children }) => <NoteHeading level="h3">{children}</NoteHeading>,
        h2: ({ children }) => <NoteHeading level={section}>{children}</NoteHeading>,
        h3: ({ children }) => <NoteHeading level={section}>{children}</NoteHeading>,
        h4: ({ children }) => <NoteHeading level={section}>{children}</NoteHeading>,
        h5: ({ children }) => <NoteHeading level={section}>{children}</NoteHeading>,
        h6: ({ children }) => <NoteHeading level={section}>{children}</NoteHeading>,
      }}>{tidyReleaseNotes(notes).replace(/^#{1,6}[ \t]+What['’]s (?:Changed|new)[ \t]*\r?$/gim, '')}</Markdown>
    </div>
  );
}
