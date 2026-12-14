import { useEffect, useRef } from 'react';
import { colors } from '../theme';
import { textareaOffset } from './selection';
import type { OriginalSelectionProps } from './OriginalSelection';
export default function OriginalSelection({ text, label, language, disabled, focusRequest, onSelect }: OriginalSelectionProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (focusRequest) ref.current?.focus(); }, [focusRequest]);
  return <textarea ref={ref} aria-label={label} lang={language} readOnly value={text} disabled={disabled}
    rows={Math.min(12, Math.max(4, text.split('\n').length + 2))}
    onSelect={event => {
      const element = event.currentTarget;
      try { onSelect(textareaOffset(text, element.value, element.selectionStart), textareaOffset(text, element.value, element.selectionEnd)); }
      catch { onSelect(-1, -1); }
    }}
    style={{ boxSizing: 'border-box', width: '100%', minWidth: 0, minHeight: 112, padding: 16, borderRadius: 16,
      border: `2px solid ${colors.border}`, color: colors.ink, background: colors.paper, fontSize: '1.3125rem',
      lineHeight: 1.6, fontFamily: 'sans-serif', resize: 'vertical', whiteSpace: 'pre-wrap' }} />;
}
