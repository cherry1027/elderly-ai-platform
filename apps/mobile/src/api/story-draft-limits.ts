export const MAX_SAVED_STORY_CHARACTERS = 40_000;

// Written text can include Unicode characters that take two UTF-16 code units.
export function storyTextExceedsLimit(content: string): boolean {
  if (content.length <= MAX_SAVED_STORY_CHARACTERS) return false;
  return content.length > MAX_SAVED_STORY_CHARACTERS * 2 || [...content].length > MAX_SAVED_STORY_CHARACTERS;
}
