import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { initials } from "@/lib/people";
import { cn } from "@/lib/utils";

/**
 * A person's picture, or their initials where there is no picture.
 *
 * `src` is what `photoSrc` in `lib/people.ts` returns for them. **The initials are drawn until the
 * picture has loaded, and stay if it never does**, which is how the Base UI avatar treats its
 * fallback. That covers a GitHub picture that has since been deleted, or a network that blocks
 * GitHub's image host, with the initials rather than a broken-image icon.
 *
 * **Hidden from screen readers**, because every place that draws one prints the person's name
 * beside it. Announced, it would read the initials and then the name, which says the same thing
 * twice; the picture itself has nothing to add that the name does not.
 *
 * `square` gives the shape to all three of the root, its border ring and the picture, because the
 * ring is a pseudo-element on the root and the picture is its own element: rounding only the root
 * would leave a round ring drawn over a square picture.
 */
export function PersonAvatar({
  name,
  src,
  className,
  fallbackClassName,
  square = false,
}: {
  /** Whatever the person is called, for their initials. */
  name: string | null | undefined;
  src: string | null;
  className?: string;
  fallbackClassName?: string;
  square?: boolean;
}) {
  return (
    <Avatar aria-hidden className={cn(square && "rounded-md after:rounded-md", className)}>
      {src && <AvatarImage src={src} alt="" className={cn(square && "rounded-md")} />}
      <AvatarFallback
        className={cn(
          "bg-primary/10 font-medium text-primary",
          square && "rounded-md",
          fallbackClassName,
        )}
      >
        {initials(name)}
      </AvatarFallback>
    </Avatar>
  );
}
