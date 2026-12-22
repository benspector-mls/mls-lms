import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Text with each pair of backticks shown as code, for short plain text such as a skill's
 * definition, which the taxonomy document writes with names like `snake_case` and `+=` in
 * backticks. A backtick with no partner stays as it is written.
 *
 * `codeClassName` sets the code's background, because the same text appears on the page and inside
 * a tooltip whose background is the page's text color.
 */
export function CodeSpans({ text, codeClassName }: { text: string; codeClassName?: string }) {
  const parts = text.split("`");
  // An even number of parts means one backtick had no partner: put it back on the last part.
  if (parts.length % 2 === 0) {
    const unclosed = parts.pop()!;
    parts[parts.length - 1] += `\`${unclosed}`;
  }

  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <code
        key={index}
        className={cn("rounded bg-foreground/10 px-1 py-0.5 font-mono text-[0.9em]", codeClassName)}
      >
        {part}
      </code>
    ) : (
      <React.Fragment key={index}>{part}</React.Fragment>
    ),
  );
}
