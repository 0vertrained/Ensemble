/**
 * Words that stay words where they are going.
 *
 * What the team writes can end up on GitHub: as the messages of its commits, and as the words of a pull
 * request. GitHub reads certain marks in both as more than words. `@name` sends that person a notice. `#12`,
 * `owner/project#12` and the address of an issue each put a line under that issue saying it was mentioned, in a
 * project that may be someone else's. A line that begins `Co-authored-by:` puts another person's name on a
 * commit. A model wrote these words, perhaps after reading a page from the web, and nobody chose to call on
 * anyone. So each such mark is written in a way a person reads the same and GitHub reads as plain text.
 *
 * The same is done everywhere, code included, with no attempt to tell where GitHub would leave a mark alone:
 * a rule with no exceptions cannot be talked round. The cost is an invisible character after each such mark,
 * which travels with a command that is copied out of the text.
 */

/** A character that takes no room and is no part of a name or a number. */
const APART = "​";

/** Where a link to GitHub goes instead: GitHub's own address for links that are to leave no trace behind them. */
const ASIDE = "https://redirect.github.com";

export function inert(text: string): string {
  return (
    text
      // A mark spelled out as a character code, such as &#64; for @, would only become the mark once GitHub
      // shows the text, after this has looked at it. So no character code is left that GitHub would read as one.
      .replace(/&(?=#|[A-Za-z][A-Za-z0-9]*;)/g, `&${APART}`)
      // A name called on. A letter or a digit right before the @, as in lodash@4 or an address for mail, calls
      // on nobody and is left as it is.
      .replace(/(?<![A-Za-z0-9])@(?=[A-Za-z0-9])/g, `@${APART}`)
      // An issue or a pull request, in this project or any other.
      .replace(/#(?=\d)/g, `#${APART}`)
      .replace(/\b(GH-)(?=\d)/gi, `$1${APART}`)
      // The address of anything on GitHub, with or without the https in front.
      .replace(/(?<![\w.-])(https?:\/\/)?(www\.)?github\.com(?=\/)/gi, (_all, scheme: string | undefined, www: string | undefined) => (scheme === undefined && www === undefined ? `github.com${APART}` : ASIDE))
      // Another person's name put on a commit.
      .replace(/^([ \t]*co-authored-by)(?=[ \t]*:)/gim, `$1${APART}`)
  );
}

/** Whether a text has nothing in it that GitHub would read as more than words. */
export const isInert = (text: string): boolean => inert(text) === text;
