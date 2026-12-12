"use client";

import * as React from "react";
import { Extension, getMarkRange } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import { TableCell, TableHeader, TableKit } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";
import { TextSelection } from "@tiptap/pm/state";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  ChevronDown,
  Code,
  FileCode,
  Heading1,
  Heading2,
  Heading3,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Pilcrow,
  Redo2,
  SquareCode,
  Strikethrough,
  Table,
  Undo2,
} from "lucide-react";

import { CodeBlockWithLanguage } from "@/components/rich-markdown-code-block";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * A box that shows markdown as formatted text — headings, lists and tables drawn as themselves —
 * and hands back markdown.
 *
 * **Why not the Markdown box alone.** Writing Markdown means knowing its syntax, and a markdown
 * table is a grid of pipes that has to be kept lined up by hand: adding a column means editing
 * every row. Here a heading is a heading and a table is a table, with buttons to add and remove
 * rows and columns, and the markdown is written when the text is read out. Tiptap is the editor;
 * its Markdown extension reads and writes GitHub-flavoured markdown, which is what the renderer
 * and the model read. `MarkdownEditor` offers this first and the Markdown box as the alternative.
 *
 * **Several lines in one table cell.** Markdown keeps a table cell on one line, so a line break
 * inside a cell is written as `<br>` and read back as a line break. The ported coding rubric
 * already lists its band descriptions that way, so it opens with each item on its own line.
 *
 * **Opening and saving without an edit hands back the text it was given.** Tiptap writes markdown
 * in its own style — `\_` for an underscore, `*` for italics, a blank line before a table — so
 * reading out text that nobody touched can still differ from what was stored. Saving that would
 * create a new rubric version that changes nothing. So the reformatted text is recorded when the
 * editor opens, and while the content still reads out as that, `onChange` is given the original
 * instead. An edit undone back to the start counts as no edit.
 *
 * Trailing blank lines are left out of that comparison. Tiptap adds an empty paragraph after a
 * final table or list the first time the editor is focused, so the caret can be placed below it,
 * and that paragraph reads out as blank lines at the end. The server trims every field before
 * comparing it with the current version, so blank lines at the end never make a version either.
 *
 * **Controlled, like the Markdown box.** A `value` the parent sets on its own — a rule set copied
 * in from "Start from", a comment box cleared after posting — replaces the content, and becomes the
 * new text an untouched editor hands back.
 */
export function RichMarkdownEditor({
  value,
  onChange,
  id,
  ariaLabel,
  placeholder,
  rows = 8,
  autoFocus,
  initialPoint,
  disabled,
  onEditAsMarkdown,
  className,
  ref,
}: {
  value: string;
  onChange: (value: string) => void;
  /** On the editable element, so a `<label htmlFor>` and a test can find it. */
  id?: string;
  /** The editable element's accessible name, since it is not a form element a label can name. */
  ariaLabel?: string;
  /** Shown in the empty box, and gone as soon as anything is typed. */
  placeholder?: string;
  /** The height the empty box is drawn at, in lines, as `rows` sets it on a `textarea`. */
  rows?: number;
  autoFocus?: boolean;
  /**
   * Where the caret starts, as a point measured from the top left of the text area, for a box
   * opened by double-clicking the rendered text at that point. The caret goes to the nearest
   * position in the text.
   */
  initialPoint?: { x: number; y: number };
  disabled?: boolean;
  /** Draws a button at the end of the toolbar that switches the field to the Markdown box. */
  onEditAsMarkdown?: () => void;
  className?: string;
  ref?: React.Ref<{ focus: () => void }>;
}) {
  /*
    `given` is the text the editor was last handed, `reformatted` is how Tiptap writes that text
    back out with trailing whitespace removed, and `sent` is what `onChange` last reported. The
    listener reads them through a ref because the editor is built once, and a listener that closed
    over the first render would keep comparing against the first value.

    `reformatted` is null until the effect below records it, and the listener hands back the
    original text only once it exists, so no update can be compared against a missing baseline.
  */
  const texts = React.useRef<{ given: string; reformatted: string | null; sent: string }>({
    given: value,
    reformatted: null,
    sent: value,
  });
  const callbacks = React.useRef({ onChange });
  React.useEffect(() => {
    callbacks.current = { onChange };
  });

  /**
   * Opens the link box, from Cmd+K or a click on a link, beside `anchor` when one is given. Null
   * while the toolbar is hidden, as when the box is disabled.
   */
  const linkBox = React.useRef<{ open: (anchor?: Element) => void }>(null);
  /** The link the pointer is over, which the address tooltip is drawn beside. */
  const [hoveredLink, setHoveredLink] = React.useState<HTMLAnchorElement | null>(null);

  const editor = useEditor({
    extensions: richMarkdownExtensions({ placeholder }),
    content: value,
    contentType: "markdown",
    editable: !disabled,
    autofocus: autoFocus && !initialPoint ? "end" : false,
    // Rendered in the browser only: the server has no document to draw an editor into, and
    // rendering it there would not match what the browser draws on its first pass.
    immediatelyRender: false,
    editorProps: {
      attributes: {
        ...(id ? { id } : {}),
        ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
        role: "textbox",
        "aria-multiline": "true",
        class: "rich-markdown px-2.5 py-2 outline-none",
      },
      /*
        A click on a link opens the link box beside it, and Cmd+click (Ctrl+click off a Mac)
        follows the link in a new tab. ProseMirror calls this only for a press and release in one
        place, so dragging across a link to select its text still selects. Shift+click is left to
        extend the selection.
      */
      handleClick: (view, pos, event) => {
        const anchor = (event.target as Element | null)?.closest("a");
        if (!anchor || event.button !== 0 || event.shiftKey || event.altKey) return false;
        if (commandKeyHeld(event)) {
          const href = anchor.getAttribute("href");
          if (href) window.open(href, "_blank", "noopener,noreferrer");
          return true;
        }
        const range = getMarkRange(view.state.doc.resolve(pos), view.state.schema.marks.link);
        if (!range || !linkBox.current) return false;
        /*
          The caret goes where the link was clicked, but at least one character in: at a link's
          first position the caret counts as outside it, and the box would open to insert a new
          link instead of showing this one's address.
        */
        const caret = Math.max(pos, range.from + 1);
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, caret)));
        /*
          Opened on the next turn of the event loop. The browser sends `click` just after the
          `mouseup` this runs in, and a box already open would take that click, landing outside
          it, as a press elsewhere and close.
        */
        setTimeout(() => linkBox.current?.open(anchor), 0);
        return true;
      },
      /*
        Typing a quote or an opening bracket over selected text puts the pair around the text
        instead of replacing it, and keeps the text selected. A backtick makes the text inline code,
        as typing a backtick on each side would, or makes code text plain again, as the Code button
        does; outside a code block, two literal backticks would be saved escaped and read as
        backticks, not code. Inside a code block, which holds no formatting, a backtick is wrapped
        around the text like the others.

        Both characters of a pair take the formatting of the text just before the selection. Typed
        at the end of a bold word, a closing bracket would otherwise be bold as well, and a bold
        word in brackets would be saved as `(**word)**`.

        ProseMirror sends text typed over a selection inside one paragraph here; a selection across
        paragraphs or table cells is replaced by the typed character.
      */
      handleTextInput: (view, _from, _to, text) => {
        const { selection, schema } = view.state;
        const close = PAIRS[text];
        if (close === undefined || selection.empty || !(selection instanceof TextSelection)) {
          return false;
        }
        const { from, to } = selection;
        const code = schema.marks.code;
        if (text === "`" && selection.$from.parent.type.allowsMarkType(code)) {
          const tr = view.state.doc.rangeHasMark(from, to, code)
            ? view.state.tr.removeMark(from, to, code)
            : view.state.tr.addMark(from, to, code.create());
          view.dispatch(tr);
          return true;
        }
        const marks = selection.$from.marks();
        const tr = view.state.tr
          .insert(to, schema.text(close, marks))
          .insert(from, schema.text(text, marks));
        view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + 1, to + 1)));
        return true;
      },
    },
    onUpdate: ({ editor: updated }) => {
      // An edit can change or remove the link under the pointer, which the address was drawn beside.
      setHoveredLink(null);
      const markdown = updated.getMarkdown();
      const next =
        markdown.trimEnd() === texts.current.reformatted ? texts.current.given : markdown;
      /*
        Focusing the editor adds a trailing paragraph and so fires this with nothing changed. The
        parent is told nothing then: a form that rebuilds its state on every change would revalidate
        and briefly disable its Save for a click into a box.
      */
      if (next === texts.current.sent) return;
      texts.current.sent = next;
      callbacks.current.onChange(next);
    },
  });

  React.useImperativeHandle(ref, () => ({ focus: () => editor?.commands.focus() }), [editor]);

  /*
    Records the baseline the first time the editor exists, and replaces the content when the parent
    hands over a value it did not receive from here. Declared before the `setEditable` effect so the
    baseline exists before anything else touches the editor.
  */
  React.useEffect(() => {
    if (!editor) return;
    if (value !== texts.current.sent) {
      editor.commands.setContent(value, { contentType: "markdown", emitUpdate: false });
      texts.current = { given: value, reformatted: null, sent: value };
    }
    if (texts.current.reformatted === null) {
      texts.current.reformatted = editor.getMarkdown().trimEnd();
    }
  }, [editor, value]);

  React.useEffect(() => {
    // `false`: Tiptap reports a change of editability as an edit unless told not to.
    editor?.setEditable(!disabled, false);
  }, [editor, disabled]);

  /*
    The caret at the point that was double-clicked. The point is measured from the text area's
    corner rather than the screen, because the toolbar above the text pushes it down from where
    the rendered text was drawn.
  */
  const textArea = React.useRef<HTMLDivElement>(null);
  /** When Escape was last pressed in the text, for Escape-then-Tab below. */
  const escapedAt = React.useRef(0);
  const placed = React.useRef(false);
  React.useEffect(() => {
    if (!editor || !initialPoint || placed.current || !textArea.current) return;
    placed.current = true;
    const corner = textArea.current.getBoundingClientRect();
    const found = editor.view.posAtCoords({
      left: corner.left + initialPoint.x,
      top: corner.top + initialPoint.y,
    });
    editor
      .chain()
      .focus()
      .setTextSelection(found?.pos ?? editor.state.doc.content.size)
      .run();
  }, [editor, initialPoint]);

  return (
    <div
      style={{ minHeight: `calc(${rows} * 1.5em + 1rem)` }}
      className={cn(
        // The same box `MarkdownSourceEditor` draws, so the two read as one kind of field.
        "flex w-full flex-col overflow-hidden rounded-lg border border-input bg-transparent text-base leading-normal transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 md:text-sm dark:bg-input/30",
        disabled && "cursor-not-allowed bg-input/50 opacity-50 dark:bg-input/80",
        className,
      )}
    >
      {editor && !disabled && (
        <Toolbar editor={editor} linkBox={linkBox} onEditAsMarkdown={onEditAsMarkdown} />
      )}
      {/*
        `min-h-0` lets a caller's `max-h-*` cap the box and have the text scroll inside it, rather
        than the content pushing the box taller than the cap.
      */}
      <div
        ref={textArea}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        /*
          Escape and then Tab, within two seconds, moves to the next field, so a keyboard user is
          never trapped in the box — the Markdown box's own rule. The Tab is stopped here, while it
          travels down to the editor, so the editor's Tab handling never sees it, and its default
          is left alone, so the browser moves the focus.
        */
        onKeyDownCapture={(event) => {
          if (event.key === "Escape") escapedAt.current = Date.now();
          else if (event.key === "Tab" && Date.now() - escapedAt.current < 2000) {
            escapedAt.current = 0;
            event.stopPropagation();
          } else if (event.key.toLowerCase() === "k" && commandKeyHeld(event) && linkBox.current) {
            /*
              Cmd+K (Ctrl+K off a Mac) opens the link box, as the link button does. Without
              `preventDefault`, Ctrl+K in Chrome on Windows would also jump to the address bar.
            */
            event.preventDefault();
            event.stopPropagation();
            setHoveredLink(null);
            linkBox.current.open();
          }
        }}
        onMouseOver={(event) => {
          if (disabled) return;
          const link = (event.target as Element).closest("a");
          setHoveredLink(link && link.getAttribute("href") ? link : null);
        }}
        onMouseLeave={() => setHoveredLink(null)}
        onMouseDown={(event) => {
          // A press hides the address, which would otherwise cover the link box a click opens.
          setHoveredLink(null);
          // A press below the last line puts the caret at the end, as it would in a `textarea`.
          if (!editor || disabled || event.target !== event.currentTarget) return;
          /*
            A press on the scrollbar is a scroll, and taking it would jump the text to the end
            instead. `clientWidth` and `clientHeight` leave the scrollbar out of the element's box,
            so a press past either edge of them is a press on it.
          */
          const target = event.currentTarget;
          const box = target.getBoundingClientRect();
          if (event.clientX > box.left + target.clientWidth) return;
          if (event.clientY > box.top + target.clientHeight) return;
          event.preventDefault();
          editor.commands.focus("end");
        }}
      >
        <EditorContent editor={editor} />
      </div>
      <LinkAddress link={disabled ? null : hoveredLink} />
      {editor && !disabled && <TableBar editor={editor} />}
    </div>
  );
}

/**
 * The editor's extensions, as a function so each editor gets its own instances.
 *
 * Exported so that text can be run through the same extensions outside a browser, to check what
 * the editor does to it; see the comment on `RichMarkdownEditor` for why that matters.
 */
export function richMarkdownExtensions({ placeholder }: { placeholder?: string } = {}) {
  return [
    StarterKit.configure({
      // A link in the editor is text to change, so clicking it places the caret instead of leaving.
      link: { openOnClick: false },
      // Replaced by `CodeBlockWithLanguage`, which adds the language picker and the colours.
      codeBlock: false,
    }),
    // Tab indents a line of code by two spaces, and Shift+Tab takes them away.
    CodeBlockWithLanguage.configure({ enableTabIndentation: true, tabSize: 2 }),
    /*
      A table cell holds paragraphs only. Markdown keeps a cell on one line, so a list, heading or
      code block typed into a cell would be flattened into broken text when the table is saved;
      with this, the list and code buttons and their typed shortcuts do nothing inside a cell.
    */
    TableKit.configure({ tableCell: false, tableHeader: false }),
    TableCell.extend({ content: "paragraph+" }),
    TableHeader.extend({ content: "paragraph+" }),
    // Sample reports open their checklist sections with `- [x]` items.
    TaskList,
    TaskItem.configure({ nested: true }),
    ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
    LeaveModEnterToTheForm,
    TabStaysInTheEditor,
    Markdown,
  ];
}

/**
 * Tab kept inside the editor, as it is in the Markdown box.
 *
 * Tab and Shift+Tab already indent and outdent a list item, a line of code, and move between table
 * cells; those extensions take the key first. This one runs after them and takes it everywhere
 * else, where it would otherwise move the focus out of the box in the middle of writing. Escape
 * and then Tab leaves the box instead; see `escapedAt` in `RichMarkdownEditor`.
 */
const TabStaysInTheEditor = Extension.create({
  name: "tabStaysInTheEditor",
  priority: 1,
  addKeyboardShortcuts() {
    return { Tab: () => true, "Shift-Tab": () => true };
  },
});

/**
 * Ctrl+Enter (Cmd+Enter on a Mac) left for the form around the editor.
 *
 * Forms use it to send: a comment posts on it, and the review screen arms its release on it. The
 * line-break extension binds it too, so without this it would add a blank line as the form sent.
 * Claiming the key here does nothing in the editor, and the key still reaches the form, because
 * the editor stops the browser's default action but not the event.
 *
 * Shift+Enter breaks a line, and inside a code block it starts a new line of code. The line-break
 * extension's own handling would leave the code block for a paragraph below it instead.
 */
const LeaveModEnterToTheForm = Extension.create({
  name: "leaveModEnterToTheForm",
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      "Mod-Enter": () => true,
      "Shift-Enter": () =>
        this.editor.isActive("codeBlock") ? this.editor.commands.newlineInCode() : false,
    };
  },
});

/**
 * The formatting buttons above the text.
 *
 * Each icon button carries its name as its accessible name and as a tooltip, because an icon alone
 * does not say which of the three kinds of list it makes.
 */
function Toolbar({
  editor,
  linkBox,
  onEditAsMarkdown,
}: {
  editor: Editor;
  linkBox: React.Ref<{ open: (anchor?: Element) => void }>;
  onEditAsMarkdown?: () => void;
}) {
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const item = listItemAtCaret(current);
      return {
        bold: current.isActive("bold"),
        italic: current.isActive("italic"),
        strike: current.isActive("strike"),
        code: current.isActive("code"),
        link: current.isActive("link"),
        // False inside inline code and code blocks, which hold no other formatting.
        canLink: current.can().setLink({ href: "https://example.com" }),
        textType: textTypeAtCaret(current),
        /*
          Which text types the line at the caret can become. A table cell holds paragraphs only,
          and the first line of a list item must stay a paragraph, so headings are refused there.
        */
        allowedTextTypes: TEXT_TYPES.filter((type) =>
          type.value === "paragraph"
            ? current.can().setParagraph()
            : current.can().setHeading({ level: type.level }),
        ).map((type) => type.value),
        bulletList: current.isActive("bulletList"),
        orderedList: current.isActive("orderedList"),
        taskList: current.isActive("taskList"),
        item,
        // False on the first item of a list, which has no item above it to be nested under.
        canIndent: item !== null && current.can().sinkListItem(item),
        canUnindent: item !== null && current.can().liftListItem(item),
        codeBlock: current.isActive("codeBlock"),
        inTable: current.isActive("table"),
        canUndo: current.can().undo(),
        canRedo: current.can().redo(),
      };
    },
  });

  const run = (command: (chain: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) =>
    command(editor.chain().focus()).run();
  const { item } = state;

  /*
    Which ends of the button row are scrolled out of sight. A Mac hides the scrollbar until the row
    is scrolled, so without a sign at the edge, an instructor in a narrow box would see no Undo or
    Insert table and conclude the editor has none. The row fades out at each end with buttons past
    it. Measured again on every scroll and whenever the row changes width.
  */
  const scroller = React.useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = React.useState({ left: false, right: false });
  React.useEffect(() => {
    const row = scroller.current;
    if (!row) return;
    const measure = () => {
      // One pixel of slack, because a zoomed page reports scroll positions in fractions of one.
      const left = row.scrollLeft > 1;
      const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
      setHidden((previous) =>
        previous.left === left && previous.right === right ? previous : { left, right },
      );
    };
    measure();
    row.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => {
      row.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, []);
  const fade =
    hidden.left || hidden.right
      ? `linear-gradient(to right, ${hidden.left ? "transparent" : "black"}, black 1.5rem, black calc(100% - 1.5rem), ${hidden.right ? "transparent" : "black"})`
      : undefined;

  return (
    <div className="@container flex items-center border-b border-border bg-muted/30">
      {/*
        The formatting buttons stay on one row and scroll sideways when the box is too narrow for
        all of them, while Edit as Markdown stays at the right end, outside the scrolling part.
        Wrapping them onto a second row instead would push the text down.

        The padding sits inside the scrolling part because a scrolling element clips whatever is
        drawn past its edge, and a focused button's ring is drawn 3px outside the button.
      */}
      <div
        ref={scroller}
        style={{ maskImage: fade }}
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto p-1 [scrollbar-width:thin]"
      >
        <Mark
          label="Bold"
          icon={<Bold />}
          pressed={state.bold}
          onPress={() => run((c) => c.toggleBold())}
        />
        <Mark
          label="Italic"
          icon={<Italic />}
          pressed={state.italic}
          onPress={() => run((c) => c.toggleItalic())}
        />
        <Mark
          label="Strikethrough"
          icon={<Strikethrough />}
          pressed={state.strike}
          onPress={() => run((c) => c.toggleStrike())}
        />
        <Mark
          label="Code"
          icon={<Code />}
          pressed={state.code}
          onPress={() => run((c) => c.toggleCode())}
        />
        <LinkButton editor={editor} active={state.link} allowed={state.canLink} ref={linkBox} />
        <Divider />
        <TextTypeMenu
          editor={editor}
          current={state.textType}
          allowed={state.allowedTextTypes}
          onChoose={(type) =>
            run((c) =>
              type.value === "paragraph" ? c.setParagraph() : c.setHeading({ level: type.level }),
            )
          }
        />
        <Divider />
        <Mark
          label="Bulleted list"
          icon={<List />}
          pressed={state.bulletList}
          onPress={() => run((c) => c.toggleBulletList())}
        />
        <Mark
          label="Numbered list"
          icon={<ListOrdered />}
          pressed={state.orderedList}
          onPress={() => run((c) => c.toggleOrderedList())}
        />
        <Mark
          label="Checklist"
          icon={<ListChecks />}
          pressed={state.taskList}
          onPress={() => run((c) => c.toggleTaskList())}
        />
        {/*
          These move the innermost list item the caret is in, as Tab and Shift+Tab do in an
          ordinary list. Unindenting an item that is not nested takes it out of the list.
        */}
        <Action
          label="Indent"
          icon={<IndentIncrease />}
          disabled={!state.canIndent}
          onPress={() => item && run((c) => c.sinkListItem(item))}
        />
        <Action
          label="Unindent"
          icon={<IndentDecrease />}
          disabled={!state.canUnindent}
          onPress={() => item && run((c) => c.liftListItem(item))}
        />
        <Divider />
        <Mark
          label="Code block"
          icon={<SquareCode />}
          pressed={state.codeBlock}
          onPress={() => run((c) => c.toggleCodeBlock())}
        />
        <Action
          label="Insert table"
          icon={<Table />}
          disabled={state.inTable}
          onPress={() => run((c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }))}
        />
        <Divider />
        <Action
          label="Undo"
          icon={<Undo2 />}
          disabled={!state.canUndo}
          onPress={() => run((c) => c.undo())}
        />
        <Action
          label="Redo"
          icon={<Redo2 />}
          disabled={!state.canRedo}
          onPress={() => run((c) => c.redo())}
        />
      </div>
      {/*
        The button with its name fits beside all the others only when the toolbar is about 46rem
        wide; below that it would hide the last formatting buttons behind the scroll. So below
        47rem, which leaves room for differences in font rendering, the icon form shows instead,
        and its name moves into a tooltip. Adding a toolbar button raises that width.
      */}
      {onEditAsMarkdown && (
        <div className="shrink-0 py-1 pr-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="hidden @min-[47rem]:inline-flex"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onEditAsMarkdown}
          >
            <FileCode data-icon="inline-start" />
            Edit as Markdown
          </Button>
          <span className="@min-[47rem]:hidden">
            <Action
              label="Edit as Markdown"
              icon={<FileCode />}
              disabled={false}
              onPress={onEditAsMarkdown}
            />
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * The kind of list item the caret is in, `listItem` for a bulleted or numbered list and `taskItem`
 * for a checklist, or null outside a list.
 *
 * The innermost item decides, because a checklist item can hold a bulleted list. The indent
 * commands are given the kind of item to move, and given the outer kind they would move the outer
 * item, so a caret in a bullet under a checklist item would indent the checklist item.
 */
function listItemAtCaret(editor: Editor): "listItem" | "taskItem" | null {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name;
    if (name === "listItem" || name === "taskItem") return name;
  }
  return null;
}

/** The kinds of line the text type menu offers, in the order it lists them. */
const TEXT_TYPES = [
  { value: "paragraph", label: "Normal text", icon: Pilcrow },
  { value: "heading1", label: "Heading 1", icon: Heading1, level: 1 },
  { value: "heading2", label: "Heading 2", icon: Heading2, level: 2 },
  { value: "heading3", label: "Heading 3", icon: Heading3, level: 3 },
] as const;

type TextType = (typeof TEXT_TYPES)[number];

/**
 * The text type of the line the caret is in, or null in a code block, which is none of them.
 *
 * A heading is checked first, because a line inside a list or a table cell is a paragraph nested
 * in the list or cell, and that paragraph is what decides the type.
 */
function textTypeAtCaret(editor: Editor): TextType["value"] | null {
  for (const type of TEXT_TYPES) {
    if (type.value !== "paragraph" && editor.isActive("heading", { level: type.level })) {
      return type.value;
    }
  }
  return editor.isActive("paragraph") ? "paragraph" : null;
}

/**
 * The button that shows the text type of the line at the caret, and the menu it opens to change it.
 *
 * In a code block the button is disabled, because a code block holds code rather than any of these
 * types, and the Code block button, shown pressed there, is what turns it back into text.
 */
function TextTypeMenu({
  editor,
  current,
  allowed,
  onChoose,
}: {
  editor: Editor;
  current: TextType["value"] | null;
  allowed: TextType["value"][];
  onChoose: (type: TextType) => void;
}) {
  const shown = TEXT_TYPES.find((type) => type.value === current) ?? TEXT_TYPES[0];
  const Icon = shown.icon;
  return (
    <DropdownMenu
      onOpenChange={(open, details) => {
        // Escape closes the menu with the caret back in the text, as it does for the link box.
        if (!open && details.reason === "escape-key") editor.commands.focus();
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Text type: ${current === null ? "Code block" : shown.label}`}
                  disabled={current === null}
                  className="gap-0.5 px-1.5"
                >
                  <Icon />
                  <ChevronDown className="size-3 opacity-60" />
                </Button>
              }
            />
          }
        />
        <TooltipContent>Text type</TooltipContent>
      </Tooltip>
      {/*
        `finalFocus={false}`: choosing a type puts the caret back in the text through `onChoose`,
        and the menu returning the focus to its button afterwards would take it out again.
      */}
      <DropdownMenuContent finalFocus={false} className="w-40">
        <DropdownMenuRadioGroup
          value={current}
          onValueChange={(value) => {
            const type = TEXT_TYPES.find((option) => option.value === value);
            if (type) onChoose(type);
          }}
        >
          {TEXT_TYPES.map((type) => (
            <DropdownMenuRadioItem
              key={type.value}
              value={type.value}
              disabled={!allowed.includes(type.value)}
            >
              <type.icon />
              {type.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The table buttons, beneath the text while the caret is in a table.
 *
 * Beneath rather than with the formatting buttons above, because a row appearing above the text
 * would push the text down at the moment the caret entered the table, and the cell the instructor
 * had just clicked would move away from the pointer.
 */
function TableBar({ editor }: { editor: Editor }) {
  const place = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      inTable: current.isActive("table"),
      inHeader: current.isActive("tableHeader"),
    }),
  });
  if (!place.inTable) return null;

  const run = (command: (chain: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) =>
    command(editor.chain().focus()).run();

  return (
    <div className="flex flex-wrap items-center gap-1 border-t border-border bg-muted/30 px-1.5 py-1">
      <span className="mr-1 text-xs text-muted-foreground">Table</span>
      {/*
        Nothing goes above the header row, and the header row cannot be deleted. Markdown has
        exactly one header row and it is always the first, so a row added above it or the row
        below it promoted by a deletion would be saved as the header, and the table would reopen
        looking different from the one that was built. Its headings are typed over instead.
      */}
      <TableButton disabled={place.inHeader} onPress={() => run((c) => c.addRowBefore())}>
        Row above
      </TableButton>
      <TableButton onPress={() => run((c) => c.addRowAfter())}>Row below</TableButton>
      <TableButton onPress={() => run((c) => c.addColumnBefore())}>Column left</TableButton>
      <TableButton onPress={() => run((c) => c.addColumnAfter())}>Column right</TableButton>
      <Divider />
      <TableButton disabled={place.inHeader} onPress={() => run((c) => c.deleteRow())}>
        Delete row
      </TableButton>
      <TableButton onPress={() => run((c) => c.deleteColumn())}>Delete column</TableButton>
      <TableButton onPress={() => run((c) => c.deleteTable())}>Delete table</TableButton>
    </div>
  );
}

/** A formatting button that shows whether the formatting is on where the caret is. */
function Mark({
  label,
  icon,
  pressed,
  onPress,
}: {
  label: string;
  icon: React.ReactNode;
  pressed: boolean;
  onPress: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Toggle
            size="sm"
            aria-label={label}
            pressed={pressed}
            onPressedChange={onPress}
            // Keeps the editor's selection: focus moving to the button would collapse it first.
            onMouseDown={(event) => event.preventDefault()}
          >
            {icon}
          </Toggle>
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The link button, and the box it opens where the link's address is typed.
 *
 * With text selected, the address is put on that text. With the caret inside a link, the box opens
 * holding that link's address, to be changed or removed. With neither, the address is inserted as
 * the link's own text, because there is no other text for the link to sit on.
 *
 * Cmd+K in the text opens the same box, through `ref`, and so does a click on a link, which passes
 * the link so the box opens beside it rather than up at the toolbar.
 *
 * `allowed` is false inside inline code and code blocks, where a link cannot be placed: the button
 * is disabled and Cmd+K does nothing, rather than the box opening and then failing to apply.
 */
function LinkButton({
  editor,
  active,
  allowed,
  ref,
}: {
  editor: Editor;
  active: boolean;
  allowed: boolean;
  ref: React.Ref<{ open: (anchor?: Element) => void }>;
}) {
  const [open, setOpen] = React.useState(false);
  const [address, setAddress] = React.useState("");
  /** What the box is drawn beside: a clicked link, or the link button when null. */
  const [anchor, setAnchor] = React.useState<Element | null>(null);
  const inputId = React.useId();
  const input = React.useRef<HTMLInputElement>(null);

  // The box opens holding the address of the link the caret is in, or empty outside a link.
  const openBox = (at: Element | null) => {
    setAddress((editor.getAttributes("link").href as string | undefined) ?? "");
    setAnchor(at);
    setOpen(true);
  };
  React.useImperativeHandle(ref, () => ({
    open: (at?: Element) => {
      if (allowed) openBox(at ?? null);
    },
  }));

  const apply = () => {
    const href = withScheme(address.trim());
    if (href === "") return;
    if (!editor.state.selection.empty) {
      editor.chain().focus().setLink({ href }).run();
    } else if (active) {
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    } else {
      /*
        `unsetMark` after inserting: the Link extension lets a link grow as text is typed at its
        end, so without this, whatever is typed after the inserted address would join the link.
      */
      editor
        .chain()
        .focus()
        .insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] })
        .unsetMark("link")
        .run();
    }
    setOpen(false);
  };

  const remove = () => {
    editor.chain().focus().unsetLink().run();
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        if (next) {
          openBox(null);
          return;
        }
        /*
          Escape, or the link button pressed again, closes the box with the caret back in the
          text. Any other way of closing leaves the focus where it went: a press elsewhere in the
          text has placed the caret somewhere new, and Tab out of the box has moved to the next
          control, which a keyboard user would otherwise be pulled back from into the text.
        */
        if (details.reason === "escape-key" || details.reason === "trigger-press") {
          editor.commands.focus();
        }
        setOpen(next);
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Toggle
                  size="sm"
                  aria-label="Link"
                  pressed={active}
                  disabled={!allowed}
                  // Keeps the editor's selection, which the link is put on when the box is applied.
                  onMouseDown={(event) => event.preventDefault()}
                >
                  <Link />
                </Toggle>
              }
            />
          }
        />
        <TooltipContent>Link</TooltipContent>
      </Tooltip>
      {/*
        `initialFocus` puts the caret in the address field however the box was opened, so a URL
        can be pasted straight after Cmd+K. `finalFocus={false}`: where the focus goes on closing
        is decided in `onOpenChange`.
      */}
      <PopoverContent
        align="start"
        anchor={anchor ?? undefined}
        initialFocus={input}
        finalFocus={false}
        className="flex flex-col gap-2"
      >
        <Label htmlFor={inputId}>Link address</Label>
        <Input
          ref={input}
          id={inputId}
          value={address}
          placeholder="https://"
          onChange={(event) => setAddress(event.target.value)}
          onKeyDown={(event) => {
            /*
              Enter applies the address, with or without Cmd. React passes events from this box up
              through the portal to the components the editor sits in, and the comment and tutor
              boxes send their message on Cmd+Enter, so the key is stopped here. For the same
              reason the box is not a `<form>`: its submit event would reach the comment form.
            */
            if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              apply();
            }
          }}
        />
        <div className="flex justify-end gap-2">
          {active && (
            <Button type="button" variant="ghost" size="sm" onClick={remove}>
              Remove link
            </Button>
          )}
          <Button type="button" size="sm" disabled={address.trim() === ""} onClick={apply}>
            Apply
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Each character that wraps a selection when typed over it, and the character that closes it. */
const PAIRS: Record<string, string> = {
  "`": "`",
  "'": "'",
  '"': '"',
  "‘": "’",
  "“": "”",
  "(": ")",
  "[": "]",
  "{": "}",
};

/**
 * The address of the link under the pointer, in a tooltip beside it, with what a click does.
 *
 * Needed because a link in the editor shows only its text: without this, the address can be seen
 * only by opening the link box. Drawn from the rendered link's `href` rather than from the
 * document, so it shows exactly where a Cmd+click goes.
 */
function LinkAddress({ link }: { link: HTMLAnchorElement | null }) {
  const href = link?.getAttribute("href") ?? "";
  const modifier = onMac() ? "⌘" : "Ctrl";
  return (
    <Tooltip open={link !== null}>
      {link && (
        <TooltipContent anchor={link} className="max-w-sm flex-col items-start gap-0.5">
          <span className="break-all">{href}</span>
          <span className="opacity-70">Click to edit · {modifier}-click to open</span>
        </TooltipContent>
      )}
    </Tooltip>
  );
}

/**
 * Whether the browser runs on a Mac, iPhone or iPad. Read when it is asked, in the browser, since
 * the server has no `navigator`.
 */
function onMac() {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
}

/**
 * Whether Cmd is held on a Mac, or Ctrl elsewhere. On a Mac, Ctrl+click opens the context menu
 * that holds "Copy link", and Ctrl+K deletes to the end of the line, so neither is taken there.
 */
function commandKeyHeld(event: { metaKey: boolean; ctrlKey: boolean }) {
  return onMac() ? event.metaKey : event.ctrlKey;
}

/**
 * The address with `https://` in front when it names no scheme of its own.
 *
 * An address typed as `docs.python.org` would otherwise be saved as a path on this site, and a
 * fellow who clicked it would reach the LMS's own "page not found" screen.
 *
 * - An address beginning `/` or `#` is left alone, because it points at a page or heading on this
 *   site on purpose.
 * - Only `http://`, `https://`, `ftp://`, `mailto:` and `tel:` count as a scheme. So
 *   `localhost:3000` is read as a host and port rather than a scheme called `localhost`, and
 *   `javascript://…` is given `https://` in front like any other unknown text.
 * - An address with `@` and no `/`, such as `name@school.org`, gets `mailto:`. With `https://` in
 *   front, a browser would read the name as a login and open the school's website.
 *
 * Every address this returns is one the Link extension accepts, so the box never has to refuse
 * one; `javascript:alert(1)` becomes a harmless web address that goes nowhere.
 */
function withScheme(address: string) {
  if (address === "" || address.startsWith("/") || address.startsWith("#")) return address;
  if (/^(https?|ftp):\/\//i.test(address) || /^(mailto|tel):/i.test(address)) {
    return address;
  }
  if (address.includes("@") && !address.includes("/")) return `mailto:${address}`;
  return `https://${address}`;
}

/** A button that does one thing once, such as inserting a table. */
function Action({
  label,
  icon,
  disabled,
  onPress,
}: {
  label: string;
  icon: React.ReactNode;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onPress}
          >
            {icon}
          </Button>
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function TableButton({
  onPress,
  disabled,
  children,
}: {
  onPress: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPress}
    >
      {children}
    </Button>
  );
}

function Divider() {
  return <span aria-hidden className="mx-1 h-4 w-px bg-border" />;
}
