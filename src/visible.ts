// Control characters, what changes the order of text, what cannot be seen, and spaces that look like the ordinary one.
const HIDDEN = /[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;

const code = (character: string): string => `\\u{${character.codePointAt(0)!.toString(16)}}`;

/** Text from a repo, safe to show in a terminal: what could mislead is shown as its code. Line breaks and tabs stay. */
export function visible(text: string): string {
  return text.replace(HIDDEN, character => (' \n\t'.includes(character) ? character : code(character)));
}

/** The same for a name, which is always on one line. */
export function visibleName(name: string): string {
  return name.replace(HIDDEN, character => (character === ' ' ? character : code(character)));
}
