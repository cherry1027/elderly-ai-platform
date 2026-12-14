import { Text } from 'react-native';
export interface OriginalSelectionProps { text: string; label: string; language: 'en' | 'sv'; disabled: boolean;
  focusRequest: number; onSelect(start: number, end: number): void }
/** Native keeps the established M1 path; this fallback never captures a selection. */
export default function OriginalSelection({ text }: OriginalSelectionProps) { return <Text selectable allowFontScaling>{text}</Text>; }
