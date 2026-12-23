"use client";

import { useMutation, useQuery } from "@tanstack/react-query";

import { shownInPlace, useServerMutation } from "@/hooks/use-server-mutation";
import * as React from "react";
import {
  CheckCheck,
  ChevronRight,
  Clock,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  Lock,
  MessageSquare,
  RotateCcw,
  Users,
  X,
} from "lucide-react";

import { AcceptAssignmentButton } from "@/components/accept-assignment-button";
import { CommentComposer, type ComposerAnchor } from "@/components/comments/comment-composer";
import { CommentList } from "@/components/comments/comment-list";
import { CommentThread, useMarkThreadRead } from "@/components/comments/comment-thread";
import type { Comment } from "@/components/comments/types";
import { EmptyState } from "@/components/list-states";
import { Markdown } from "@/components/markdown";
import { AssignmentKindIcon, SubmissionStatusBadge } from "@/components/status-badge";
import { SubmittedDocumentRow } from "@/components/submitted-document";
import { TutorChat } from "@/components/tutor/tutor-chat";
import { UploadedFileRow } from "@/components/uploaded-file";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { panelSurface } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { handInMethodsFor, hasAcceptStep, taskIsSelfMarked } from "@/lib/assignments/spec";
import { roundPoints, rowTotals } from "@/lib/grade/report-text";
import { courseLessonsHref } from "@/lib/links";
import type { AssignmentKind } from "@/lib/generated/prisma/enums";
import {
  acceptAttributeFor,
  checkUpload,
  describeAcceptedTypes,
  formatBytes,
  MAX_SUBMISSION_ARTIFACTS,
  MAX_UPLOAD_BYTES,
} from "@/lib/uploads/file-types";
import { sendFile } from "@/lib/uploads/send-file";
import { useTRPC } from "@/trpc/client";
import {
  completionMeta,
  feedbackIsUnread,
  formatDate,
  formatDueDate,
  formatPercent,
  handInMode,
  LATENESS_META,
  scorePercent,
  sectionLabel,
  shortSha,
  type HandInMode,
} from "@/lib/status";
import { lateness, type Lateness, type LatenessFacts } from "@/lib/submissions/hand-in";
import { cn } from "@/lib/utils";

import type { Assignment, Submission } from "./types";

/**
 * What a fellow's own copy of a piece of work says about when it arrived: nothing when it was on
 * time, and the word in brackets otherwise.
 *
 * Beside the work rather than as a badge, because this is a sentence a fellow reads — "Your pull
 * request (extended)" — and the pill vocabulary belongs to the screens that list many submissions
 * at once.
 */
function latenessNote(dueAt: Date | null, submission: Omit<LatenessFacts, "dueAt">): string {
  const verdict = lateness({ ...submission, dueAt });
  return verdict === "onTime" ? "" : ` (${LATENESS_META[verdict].label.toLowerCase()})`;
}

/**
 * One assignment, in a panel over the course list.
 *
 * **A panel rather than a row that expands, and rather than a page of its own.** The list stays
 * visible behind it, which is what a student wants when they are working down a module — and it
 * has an address, which a collapsed row does not. That address is what the dashboard links to.
 *
 * **The work and the feedback cost no query.** Both come from the assignment row the course page
 * already fetched, with sections already collapsed to the instructor's edits on the server — so
 * the model's unedited output never travels to a student's browser.
 *
 * **The conversation is the one thing fetched**, and only once its tab is opened: it is the part
 * that changes while the page sits open, and fifty rows of a course list have no use for bodies of
 * text. The list carries the unread count, so the badge is right before anything is asked for.
 *
 * Three tabs, for questions asked at different times: what do I hand in, what did my instructor
 * say, and everything either of us said about it.
 */
export function AssignmentPanel({
  assignment,
  now,
  open,
  onOpenChange,
  preview = false,
  readOnly = false,
  fallback,
}: {
  /** Null while nothing is selected, which is what keeps one panel serving a whole page. */
  assignment: Assignment | null;
  /** Read once on the server, so a relative time is the same string in both render passes. */
  now: Date;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * An instructor reading their own assignment as a student would, from the Curriculum page.
   * The panel shows the state a student meets before they have started — the submission, if the
   * payload somehow carries one, is ignored — and everything a student could press is drawn
   * greyed and unpressable.
   */
  preview?: boolean;
  /**
   * An instructor looking through one of their fellows' accounts, from the roster.
   *
   * Unlike `preview`, the fellow's own submission, feedback and conversation are all shown, because
   * seeing them is why the instructor came. Everything that would write is drawn greyed and
   * unpressable, and opening the conversation does not mark it read, which would take it off the
   * fellow's dashboard before they had seen it. The server refuses every write regardless; this is
   * so the screen does not offer what will be refused.
   */
  readOnly?: boolean;
  /**
   * What the open sheet shows while `assignment` is null. A caller that opens the panel before
   * its payload has arrived owes the reader a body for the wait and for the failure — without
   * one, a read that errors leaves an open, permanently empty sheet indistinguishable from a
   * slow load.
   */
  fallback?: React.ReactNode;
}) {
  /*
    Which tab is showing is deliberately not in the address, unlike which assignment is.

    A link to an assignment is a link to the work; a link to a tab of it is a claim about what the
    reader should look at first, and the answer to that changes with the row rather than with the
    link. Feedback opens when there is feedback, which is the same rule for a dashboard link and a
    row press, and neither needs the URL to say so.
  */
  /*
    A preview shows the assignment as a student meets it before they have started, and ignoring
    the submission is what makes that one deterministic state: no repository links, no Feedback
    tab, no alerts about revised work — only what the instructor wrote.
  */
  const submission = preview ? null : (assignment?.submissions[0] ?? null);
  const rounds = submission ? feedbackRounds(submission) : [];
  const hasFeedback = rounds.length > 0;

  /*
    Keyed on the assignment so the tab resets when the panel is pointed at a different row.
    Without the key, opening a graded assignment, closing it, and opening an ungraded one would
    leave the selection on a tab that is no longer rendered.
  */
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {/*
        Wider than the default, which is 384 pixels and too narrow to read a feedback report in.
        The variant prefix has to match the class it replaces — `tailwind-merge` only drops a
        duplicate when the whole chain agrees, so a bare `sm:max-w-2xl` would leave both widths
        in the list and let source order decide.
      */}
      <SheetContent className="w-full gap-0 p-0 data-[side=right]:sm:max-w-2xl">
        {assignment ? (
          <PanelBody
            key={assignment.id}
            preview={preview}
            readOnly={readOnly}
            assignment={assignment}
            submission={submission}
            rounds={rounds}
            hasFeedback={hasFeedback}
            now={now}
          />
        ) : fallback ? (
          // The title PanelBody's header would carry, because the dialog must be named even
          // while what it will hold is still on the way.
          <>
            <SheetTitle className="sr-only">Assignment</SheetTitle>
            {fallback}
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function PanelBody({
  preview,
  readOnly,
  assignment,
  submission,
  rounds,
  hasFeedback,
  now,
}: {
  preview: boolean;
  readOnly: boolean;
  assignment: Assignment;
  submission: Submission | null;
  rounds: FeedbackRound[];
  hasFeedback: boolean;
  now: Date;
}) {
  const trpc = useTRPC();

  /*
    Seeded from the list payload and cleared here, so opening the tab makes the badge vanish and
    moves nothing else. The `key` on this component re-seeds it for a different row.
  */
  const [unread, setUnread] = React.useState(submission?.unreadCommentCount ?? 0);

  /*
    Unread feedback outranks an unread reply, because a reply is usually about the grade and
    landing on Comments would show the answer before the thing it answers.
  */
  const feedbackUnread = submission != null && hasFeedback && feedbackIsUnread(submission);
  const [tab, setTab] = React.useState(
    feedbackUnread ? "feedback" : unread > 0 ? "comments" : hasFeedback ? "feedback" : "submission",
  );

  /*
    Held here rather than in the composer: Base UI unmounts the panel that is not showing, so a
    half-typed question would be lost by pressing Feedback and coming back.
  */
  const [draft, setDraft] = React.useState("");
  const [tutorDraft, setTutorDraft] = React.useState("");
  const [anchor, setAnchor] = React.useState<ComposerAnchor | null>(null);
  const [announcement, setAnnouncement] = React.useState("");

  // Asked only once the tab is opened, so reading a course page fetches no conversations.
  // Never in a preview: the thread is resolved against the caller's own submission, and the
  // previewing instructor has none — the tab that would ask is not rendered there either.
  const comments = useQuery({
    ...trpc.submissionComments.thread.queryOptions({ assignmentId: assignment.id }),
    enabled: !preview && tab === "comments",
  });

  // Mounting the thread is reading it, because the panel does not render it until selected — except
  // for an instructor looking through the fellow's account, whose reading is not the fellow's.
  const autoRead = useMarkThreadRead({
    thread: comments.data,
    enabled: !readOnly && tab === "comments",
    onRead: () => setUnread(0),
  });

  /*
    Putting the conversation back on the dashboard, for a student who opened it in passing and
    wants to come back to it properly.

    `onMutate` rather than `onSuccess`: the refetch that `useServerMutation` sets off arrives with
    the messages unread again, and the effect above would read them the moment it did. Suppressing
    it before the request leaves is what makes the button mean what it says.
  */
  const settled = useServerMutation();
  const markUnread = useMutation(
    trpc.submissionComments.markUnread.mutationOptions(
      settled({
        onMutate: () => autoRead.suppress(),
        onSuccess: (result) => setUnread(result.unreadCount),
      }),
    ),
  );

  /*
    Whether there is anything to put back. Read against `unread` rather than the thread's own count,
    because the effect above clears the badge without refetching — the count on the payload is still
    the one from before it was read, and testing it would hide the button on the one thread the
    student has this moment finished reading.
  */
  const threadCanBeUnread =
    unread === 0 &&
    comments.data?.submissionId != null &&
    comments.data.comments.some((comment) => !comment.isMine && comment.deletedAt === null);

  /** Answering one round from its card on the Feedback tab, which is where it was read. */
  function respondToRound(round: FeedbackRound) {
    // The pre-drafts fallback round names no draft, so there is nothing for a comment to point at.
    setAnchor(round.key === "submission" ? null : { id: round.key, number: round.number });
    setTab("comments");
  }

  return (
    <>
      <PanelHeader assignment={assignment} submission={submission} readOnly={preview || readOnly} />

      {/*
        Said once, above everything, because it is the one sentence that explains every greyed
        control below it.
      */}
      {preview && (
        <p className="border-b border-border bg-muted/50 px-4 py-2 text-sm text-muted-foreground">
          A preview of this assignment as a student sees it before starting. Nothing in it can be
          pressed.
        </p>
      )}
      {readOnly && (
        <p className="border-b border-border bg-muted/50 px-4 py-2 text-sm text-muted-foreground">
          You are viewing this fellow&apos;s account read-only. Nothing can be changed on their
          behalf.
        </p>
      )}

      <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1 gap-0 my-3">
        {/*
          Comments is always reachable for a student, so a student always has at least two tabs.
          A preview hides it — the thread is resolved against a submission the previewing
          instructor does not have, and an unstarted assignment has no conversation to show —
          leaving the one tab that holds what the instructor came to check. The Feedback trigger
          stays conditional: an empty one reads as a page that failed to load.
        */}
        <TabsList className="mx-4 mb-3 w-auto self-start">
          <TabsTrigger value="submission">Submission</TabsTrigger>
          {hasFeedback && (
            <TabsTrigger value="feedback">
              Feedback
              {/*
                A count, because a resubmission is graded afresh rather than as an edit and the
                rounds accumulate. "Feedback 2" says there is more than one report to read, which
                the tab alone cannot.
              */}
              {rounds.length > 1 && (
                <span className="ml-1.5 text-xs text-muted-foreground">{rounds.length}</span>
              )}
            </TabsTrigger>
          )}
          {!preview && (
            <TabsTrigger value="comments">
              Comments
              {/*
                Filled where the round count beside it is muted: that one is how much there is to
                read, this one how much is new. Not `Badge`, which is `h-5` in an `h-8` list.
              */}
              {unread > 0 && (
                <span className="ml-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-medium text-primary-foreground tabular-nums">
                  {unread}
                  <span className="sr-only"> unread</span>
                </span>
              )}
            </TabsTrigger>
          )}
          {/*
            The Tutor is a tab beside Comments because both are where a stuck fellow goes; the
            difference is who answers. Not in a preview, which has no fellow to keep a conversation
            for.
          */}
          {!preview && <TabsTrigger value="tutor">Tutor</TabsTrigger>}
        </TabsList>

        {/* The panels scroll, not the panel, so the header stays put while a long report moves. */}
        <TabsContent value="submission" className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          {/*
            The disabled fieldset is what makes a preview read-only. Disabling a fieldset natively
            disables every form control beneath it — the hand-in forms, the LINK/FILE chooser, a
            task's Mark-done button, the pointer to Comments — without a prop threaded into each,
            and `buttonVariants` already styles `disabled:`, so the controls grey themselves. The
            one control it cannot reach is the Drive copy link, a real anchor, which is why
            `AcceptAssignmentButton` takes `disabled` on its own. `min-w-0` undoes the element's
            default `min-width: min-content`, which would stop long content shrinking with the
            sheet.
          */}
          <fieldset disabled={preview || readOnly} className="min-w-0">
            <SubmissionTab
              preview={preview || readOnly}
              assignment={assignment}
              submission={submission}
              onOpenComments={() => setTab("comments")}
            />
          </fieldset>
        </TabsContent>

        <TabsContent value="feedback" className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          {/*
            `contents` so the fieldset takes no box of its own and the layout is the tab's. The
            disabled attribute still reaches every button beneath it, which is Mark as read and
            the Respond links that open the composer.
          */}
          <fieldset disabled={readOnly} className="contents">
            {submission && hasFeedback ? (
              <div className="flex flex-col gap-4">
                <MarkFeedbackRead submission={submission} />
                <FeedbackHistory
                  rounds={rounds}
                  comments={comments.data?.comments ?? []}
                  now={now}
                  onRespond={respondToRound}
                />
              </div>
            ) : (
              <EmptyState
                icon={<MessageSquare />}
                title="No feedback yet"
                description="Your instructor's feedback appears here once it is released."
              />
            )}
          </fieldset>
        </TabsContent>

        {/*
          The one panel that is not itself the scroller: the composer stays at the foot of the
          sheet, so the `min-h-0 flex-1` chain carries on into the thread. `shrink-0` stops a long
          conversation squeezing the textarea to nothing.
        */}
        <TabsContent value="comments" className="flex min-h-0 flex-1 flex-col">
          {/*
            The conversation is shown to an instructor looking through the fellow's account, and
            nothing in it can be pressed: not the composer, not Mark as unread, not withdrawing one
            of the fellow's own messages. `contents` keeps the tab's column layout intact.
          */}
          <fieldset disabled={readOnly} className="contents">
            <CommentThread
              thread={comments.data}
              loading={comments.isPending}
              error={comments.isError}
              onRetry={() => void comments.refetch()}
              now={now}
              assignmentId={assignment.id}
              emptyTitle="No comments yet"
              emptyDescription="Ask your instructor anything about this assignment. You do not need to have handed anything in."
              announcement={announcement}
              className="min-h-0 flex-1 overflow-y-auto px-4 pb-4"
            />

            {/*
            Offered only once there is nothing left unread and there is something that could be:
            a conversation holding only your own messages, or only withdrawn ones, has nothing to
            come back to. It sits above the composer because it is about what has been read rather
            than about what to write, and it is drawn here rather than inside `CommentThread` so
            that no instructor screen grows a control only a student has a use for.
          */}
            {threadCanBeUnread && (
              <div className="flex shrink-0 flex-col items-start gap-1 border-t border-border px-4 pt-3">
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground"
                  disabled={markUnread.isPending}
                  onClick={() => markUnread.mutate({ submissionId: comments.data!.submissionId! })}
                >
                  <RotateCcw data-icon="inline-start" />
                  {markUnread.isPending ? "Saving…" : "Mark as unread"}
                </Button>
                {markUnread.error && (
                  <p className="text-sm text-destructive" role="alert">
                    {markUnread.error.message}
                  </p>
                )}
              </div>
            )}

            <div className="shrink-0 border-t border-border px-4 py-3">
              <CommentComposer
                assignmentId={assignment.id}
                value={draft}
                onValueChange={setDraft}
                anchor={anchor}
                onClearAnchor={() => setAnchor(null)}
                onPosted={() => setAnnouncement("Comment posted.")}
                disabled={readOnly}
              />
            </div>
          </fieldset>
        </TabsContent>

        {/*
          Open rather than behind a button, because choosing the tab is the choice. An instructor
          looking through the fellow's account reads the conversation and can send nothing.
        */}
        <TabsContent value="tutor" className="flex min-h-0 flex-1 flex-col px-4 pb-4">
          <TutorChat
            courseId={assignment.courseId}
            scope={{ assignmentId: assignment.id }}
            audience="fellow"
            lessonsBase={courseLessonsHref(assignment.courseId)}
            disabled={readOnly}
            draft={tutorDraft}
            onDraftChange={setTutorDraft}
            layout="panel"
          />
        </TabsContent>
      </Tabs>
    </>
  );
}

/**
 * The same facts the row carries, so the panel confirms what was pressed rather than surprising
 * the reader with a different summary of it.
 */
function PanelHeader({
  assignment,
  submission,
  readOnly,
}: {
  assignment: Assignment;
  submission: Submission | null;
  /**
   * True in a preview and for an instructor viewing as the fellow. Passed explicitly because the
   * header sits outside the disabled fieldsets that make the tabs read-only.
   */
  readOnly: boolean;
}) {
  const status = submission?.status ?? "NOT_STARTED";
  const graded = submission?.finalScore != null;
  const verdict = graded ? completionMeta(submission?.isComplete) : null;
  const percent = scorePercent(submission?.finalScore, submission?.finalScorePossible);

  /*
    A student who has pushed commits since their grade is asked to say when they are finished,
    and an instructor sees them as still working until they do. At the foot of the Submission tab
    the button was below the instructions and the attachments, where a student who opened the
    panel to read their feedback never scrolled. Beside the status and the score, it sits next to
    the two facts it changes.

    Only on `GRADED`: `declareResubmission` refuses anything not yet graded, and on `RESUBMITTED`
    the request has already been made.
  */
  const canAskForReview =
    submission != null && status === "GRADED" && pushedSinceGrading(submission);

  return (
    <SheetHeader className="gap-2 border-b border-border p-4 pr-14">
      {/*
        The kind in front of the title, as it is on the row this panel opened from. It was a pill
        below, in the line of badges with the status and the score, which put a fact that never
        changes among the two that do.
      */}
      <SheetTitle className="flex items-start gap-2 text-base leading-snug">
        <AssignmentKindIcon assignment={assignment} className="mt-0.5" />
        {assignment.title}
      </SheetTitle>

      <SheetDescription className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span>{assignment.courseUnit.name}</span>
        {/*
          The separator is only drawn where the two sit on one line. Wrapped — which on a phone is
          every long unit name — it was left stranded at the end of the first line with nothing
          after it, which reads as data that failed to load rather than as punctuation. The gap
          separates them once they stack.
        */}
        <span aria-hidden="true" className="hidden sm:inline">
          ·
        </span>
        {/*
          **The deadline this fellow is working to.** `assignment.dueAt` already holds theirs —
          the procedure substituted an agreed extension before the payload left the server — so
          this line needs no branch to show the right date.

          The note beside it is the part the date alone cannot say: that this one was agreed rather
          than the deadline everybody else has, so a fellow reading their own page can tell an
          extension they were granted from a class deadline they misremembered.
        */}
        <span>{assignment.dueAt ? `Due ${formatDueDate(assignment.dueAt)}` : "No due date"}</span>
        {submission?.extendedDueAt != null && (
          <span className="text-sky-700 dark:text-sky-300">Extended for you</span>
        )}
      </SheetDescription>

      {/*
        Who this is handed in with, said before anything else about the work.

        A student opening a team assignment needs to know two things at once: that one piece of
        work is expected rather than one each, and who else it belongs to. Both are here rather
        than in the submission tab, because they change what every part of the panel below means —
        the score is the team's, the feedback is the team's, and the Update box replaces something
        a teammate may have handed in.

        **Read from the assignment, not from the submission.** A fellow belongs to their team from
        the moment they are put on it, and on self-directed team work there is no Accept — so no
        submission row exists until somebody hands something in, and this said nothing for the whole
        time the team was working.

        `team` is null on individual work, and null too for a fellow on none of the set's teams. In
        both cases this is absent rather than saying "no team", which would read as something being
        wrong.

        A team of one states the fact and promises nothing. Reading the team from membership means
        this is now shown to a fellow placed alone on a team before anything has happened, possibly
        for the whole project — so a phrasing implying somebody is still to join would be a promise
        the application has no basis for.
      */}
      {assignment.team && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-muted/50 px-2.5 py-1.5 text-sm">
          <Users className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="font-medium">{assignment.team.name}</span>
          <span className="text-muted-foreground">
            {assignment.team.members.length === 1
              ? "— You are the only member of this team"
              : `— ${assignment.team.members
                  .map((member) => member.displayName ?? "a teammate")
                  .join(", ")}`}
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <SubmissionStatusBadge status={status} audience="student" />
        {/* The score carries the verdict, for the reason it does on the row: "Graded" is blue,
            and green means the completion threshold was met and nothing else. */}
        <span className={cn("text-sm tabular-nums", verdict?.className)}>
          {graded ? (
            <>
              {verdict && <span className="sr-only">{verdict.label}. </span>}
              <span className="font-medium">
                {submission?.finalScore}/{submission?.finalScorePossible}
              </span>{" "}
              <span className={verdict ? undefined : "text-muted-foreground"}>
                {formatPercent(percent)}
              </span>
            </>
          ) : (
            <span className="text-muted-foreground">{assignment.pointValue} pts</span>
          )}
        </span>
        {canAskForReview && (
          <RequestReviewButton
            submissionId={submission.id}
            disabled={readOnly}
            className="ml-auto items-end"
          />
        )}
      </div>
    </SheetHeader>
  );
}

/**
 * A student saying they have read the report.
 *
 * It gates nothing — resubmitting never waits on it — and the wording avoids implying otherwise.
 * What it does is take the assignment off their dashboard, which is the difference between a list
 * of what needs attention and a list of everything that exists.
 */
function MarkFeedbackRead({ submission }: { submission: Submission }) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const mark = useMutation(
    trpc.submissions.markFeedbackReviewed.mutationOptions(settled({ onError: shownInPlace })),
  );

  if (!feedbackIsUnread(submission)) {
    /*
      The date rather than a tick, because the useful fact afterwards is when — a student looking
      at a report from three weeks ago wants to know whether they have been back to it since.
      Nothing is shown at all when the column is somehow empty, which only a row this component
      has never written can be.
    */
    return submission.feedbackReviewedAt ? (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <CheckCheck aria-hidden="true" className="size-3.5" />
        Marked as read on {formatDate(submission.feedbackReviewedAt)}
      </p>
    ) : null;
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        size="sm"
        variant="outline"
        disabled={mark.isPending}
        onClick={() => mark.mutate({ submissionId: submission.id })}
      >
        <CheckCheck data-icon="inline-start" />
        {mark.isPending ? "Saving…" : "Mark as read"}
      </Button>
      {mark.error && (
        <p className="text-sm text-destructive" role="alert">
          {mark.error.message}
        </p>
      )}
    </div>
  );
}
/**
 * The work: what it is, how it is handed in, and what was handed in. Everything here is
 * student-safe — their own repository and the instructions — never a draft, a flag, or an
 * instructor note.
 *
 * `submission` is null for an assignment nobody has started: a self-directed one,
 * where there is no Accept to create the row, and a REPO or GOOGLE_DRIVE one before it is
 * accepted.
 *
 * The feedback is deliberately not here. It was, when this was the inside of a collapsed row and
 * there was one surface for everything; a report and a submission form are two different things
 * to be doing, and the tab beside this one is the whole reason they are now apart.
 */
function SubmissionTab({
  preview,
  assignment,
  submission,
  onOpenComments,
}: {
  /** True in the instructor's read-only preview, where nothing here may write. */
  preview: boolean;
  assignment: Assignment;
  submission: Submission | null;
  /** Opens the Comments tab, for the pointer at the foot of this one. */
  onOpenComments: () => void;
}) {
  const status = submission?.status ?? "NOT_STARTED";
  const revised = submission != null && pushedSinceGrading(submission);

  /*
    Graded below the threshold, which is a second attempt outstanding rather than a finished
    assignment. `isComplete` and never a comparison of the score against the threshold — that
    judgment is made once, in `approveDraft`, and the threshold is not sent to a student at all.
  */
  const needsAnotherAttempt =
    (assignment.kind === "REPO" || assignment.kind === "TASK") &&
    status === "GRADED" &&
    submission?.isComplete === false;

  /*
    What this assignment can be handed in as, which is what decides whether it draws a form at
    all. Empty for a repository and for a task — see the ternary that reads it below.
  */
  const handInMethods = handInMethodsFor(assignment);

  const inQueue =
    status === "SUBMITTED" ||
    status === "DRAFT_READY" ||
    status === "NEEDS_MANUAL_REVIEW" ||
    status === "GRADING_FAILED";

  /*
    Whether this student may hand in, and what handing in would mean right now.

    Only meaningful for the three kinds with no pull request; a REPO assignment is submitted by
    opening one and neither form below is rendered for it. `instructorHasStarted` is false when
    there is no submission at all, which is the same answer the absent row implies.
  */
  const mode = handInMode(submission?.status ?? null, submission?.instructorHasStarted ?? false);

  // Nothing has been handed out yet, on a kind that hands something out. The panel is where
  // this now lives as well as on the row, because a student who opened the panel to read the
  // instructions should be able to start without closing it again.
  const awaitingAccept =
    (!submission || status === "NOT_STARTED") && hasAcceptStep(assignment.kind);

  /*
    Whether the copy control is offered. A repository is generated once and the row then holds its
    address, so the control is replaced by the link to it — which is what `RepoLinks` draws below.
    A Drive copy is made by Google, owned by the student, and recorded here not at all: there is
    nothing to link to, and nothing to break by taking another, since `acceptDriveAssignment`
    promotes a status only from `NOT_STARTED` and is otherwise a no-op on the row.

    Withdrawing it after the first press is what left a student whose copy never arrived — a lost
    connection at Google's prompt is enough — with no way to start the work at all.
  */
  const canCopyTemplate = awaitingAccept || assignment.kind === "GOOGLE_DRIVE";

  return (
    <div className="flex flex-col gap-4">
      {canCopyTemplate && (
        <div className={cn(panelSurface, "flex flex-col items-start gap-2 p-4")}>
          {/*
            Text that stays true of a student who took their copy weeks ago, which is what lets the
            Drive card persist. The Drive copy is not somewhere "only you and your instructor can
            open" — their instructor reads it because they hand in its link, which is worth saying
            plainly here
            rather than leaving a student with no reason to check the document's sharing.
          */}
          <p className="text-sm font-medium">
            {assignment.kind === "REPO" ? "Your own repository" : "Your copy of the template"}
          </p>
          <p className="text-sm text-muted-foreground">
            {assignment.kind === "REPO"
              ? "This makes a private repository for your work and gives you a draft branch to push to."
              : "Hand in the link to the copy you want graded."}
          </p>
          <AcceptAssignmentButton
            assignmentId={assignment.id}
            kind={assignment.kind}
            templateDriveUrl={assignment.templateDriveUrl}
            disabled={preview}
          />
        </div>
      )}

      {submission && <RepoLinks submission={submission} dueAt={assignment.dueAt} />}

      {/*
        The assignment's own instructions, where the instructor wrote any. Above the
        mechanical steps because it says what the work is, and those say how to hand it in.
      */}
      {assignment.submissionInstructions && (
        <div className={cn(panelSurface, "p-4")}>
          <p className="mb-2 text-sm font-medium">Instructions</p>
          <Markdown className="text-sm" content={assignment.submissionInstructions} />
        </div>
      )}

      {assignment.kind === "REPO" && status === "ACCEPTED" && (
        <div className={cn(panelSurface, "p-4")}>
          <p className="mb-2 text-sm font-medium">How to submit</p>
          <ol className="ml-4 list-decimal text-sm text-muted-foreground [&>li]:mt-1">
            {/*
              First, because nothing below it is possible until the invitation is accepted, and
              the invitation is the step a student is most likely to miss — it arrives by email
              rather than on this screen, and GitHub cancels it after 7 days. The warning shown
              when Accept is pressed is a toast that goes away; this is where a student who came
              back a day later reads the same thing.
            */}
            <li>
              Accept the GitHub invitation to your repository (emailed to you, and shown when you
              open the repository). It expires after 7 days; after that your instructor has to send
              a new one.
            </li>
            <li>
              Commit and push your work to the <code>draft</code> branch of your repository.
            </li>
            <li>
              Open a pull request from <code>draft</code> into <code>main</code>.
            </li>
            <li>Your instructor reviews the pull request and releases feedback here.</li>
          </ol>
        </div>
      )}

      {/*
        Which member handed in what is standing.

        Phrased as "handed in by" rather than naming the reader in the second person, because the
        panel does not know which member is reading it — and the sentence is true and useful either
        way. It sits above the work rather than beside the forms, because what it explains is the
        work: a member who did not hand this in needs to know that before they consider taking
        something off it.
      */}
      {assignment.teamSetId !== null &&
        submission?.handedInBy &&
        (submission.artifacts.length > 0 || submission.prUrl) && (
          <p className="text-sm text-muted-foreground">
            Handed in by{" "}
            <span className="font-medium text-foreground">
              {submission.handedInBy.displayName ?? "a teammate"}
            </span>
            . Anybody on the team can add to this or take something off it.
          </p>
        )}

      {/*
        Everything attached, in the order it was attached, each with a way to take it off.

        A list rather than whichever hand-in was most recent, which is the whole of this feature: a
        student handing in a document and a photograph of their whiteboard has handed in both, and
        what their instructor opens is both. The forms below add to this list and never replace it.

        Above the forms rather than below them, because a student opening a row wants to know what
        is in first and how to change it second.

        Each is closed on arrival, unlike the review screen. A student knows what they handed in
        and came here to check that it arrived, which the name and the address answer on their own
        — and each one is a click away for the times they want to look. The address is shown rather
        than hidden behind the button, so a student can see whether the link they pasted is the one
        they meant, which catches the commonest mistake while it can still be fixed quietly.
      */}
      {submission?.artifacts.map((artifact) => (
        <AttachmentRow
          key={artifact.id}
          artifact={artifact}
          lateness={lateness({ ...submission, dueAt: assignment.dueAt })}
          driveKind={assignment.kind === "GOOGLE_DRIVE"}
          // Removable on exactly the terms the forms are offered on. While an instructor is
          // reading, the server refuses both, and the notice below says why.
          removable={mode !== "locked"}
        />
      ))}

      {/*
        An assignment with no pull request to observe is handed in as an act rather than as
        something inferred. `handInMode` decides which act it is — a first submission, a
        correction to work still waiting, or a second attempt after a grade — and `locked` is
        where an instructor has it open, which `assertCanHandIn` refuses server-side.

        Which forms are offered comes from the assignment rather than from its kind, because one
        kind now answers this three ways. Both forms are offered on exactly the same terms.

        A task takes neither, and nor does a repository. `handInMethodsFor` answers empty for
        both — a task has nothing to hand in, and a repository's work arrives as a pull request
        this application watches rather than as something typed into this panel. `HandInForms`
        reads an empty answer as "no link and no file", falls through to its link branch, and
        draws a box for a URL nobody is being asked for, which for a repository sat directly
        beneath the steps telling the fellow to open a pull request instead.

        So the question is asked here, once, and it is asked of the methods rather than of the
        kind: a task gets the button that is its whole interface, a repository gets the steps
        above and no form at all, and a kind added later that hands in nothing is right without
        this line being revisited.
      */}
      {assignment.kind === "TASK" ? (
        <TaskCompletion assignment={assignment} submission={submission ?? null} />
      ) : (
        handInMethods.length > 0 &&
        mode !== "locked" && (
          <HandInForms assignment={assignment} submission={submission ?? null} mode={mode} />
        )
      )}

      {/*
        Why the box is gone, said where the box was.

        A control that silently disappears is the same problem as one that refuses without
        explaining: a student who came here to fix a wrong link needs to know it is too late and
        what happens next, not to find nothing and wonder whether the page is broken.

        It says somebody is reading the work and deliberately not which grading state it is in.
        That distinction is the reason the screen is handed one boolean — see `handInMode`.
      */}
      {mode === "locked" && (
        <Alert>
          <Lock className="size-4" />
          <AlertTitle>This can no longer be changed</AlertTitle>
          <AlertDescription>
            Your instructor is reviewing it. Once their feedback arrives you can hand in revised
            work.
          </AlertDescription>
        </Alert>
      )}

      {/*
        Every queue state a student can be in reads the same way, deliberately: whether a
        draft exists, failed, or was never attempted is this system's business.
      */}
      {inQueue && (
        <Alert>
          <Clock className="size-4" />
          <AlertTitle>Waiting on your instructor</AlertTitle>
          <AlertDescription>
            {assignment.kind === "REPO"
              ? "Your pull request is in. Feedback appears here once it is released."
              : "Your work is in. Feedback appears here once it is released."}
          </AlertDescription>
        </Alert>
      )}

      {status === "RESUBMITTED" ? (
        <Alert>
          <RotateCcw className="size-4" />
          <AlertTitle>Your revision is being reviewed</AlertTitle>
          <AlertDescription>
            You asked for another look. Your most recent feedback is on the Feedback tab; a new
            review will be added there when it is ready.
          </AlertDescription>
        </Alert>
      ) : revised ? (
        <Alert>
          <RotateCcw className="size-4" />
          <AlertTitle>You have pushed changes since this feedback</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            <p>
              Your feedback describes commit {shortSha(submission.gradedHeadSha)}; your repository
              is now at {shortSha(submission.headSha)}. Pushing does not ask for another review.
              When you are finished, press <strong>Ask for another review</strong> at the top of
              this panel.
            </p>
          </AlertDescription>
        </Alert>
      ) : needsAnotherAttempt ? (
        /*
          Below the threshold, on a repository, with nothing pushed since. Without this the panel
          says nothing at all in the one state where the student has the most to do — the score is
          red on the row behind it and the report is on the tab beside it, and neither says what
          to do next.

          No button, because there is nothing yet to ask a review of: `declareResubmission` refuses
          while `headSha` still equals `gradedHeadSha`, so offering it here would hand the student
          an error instead of a second attempt. It appears in the panel header, the moment there
          is a commit to review.

          REPO and TASK. The two link and file kinds carry their own hand-in form directly above
          this, and `handInMode` already labels it "Submit your revised work" — an alert repeating
          that would be a second instruction for one act. A task's button says only "Mark as
          done", which does not say that it came back or that anything is expected to change, so
          this is where a task is told.
        */
        <Alert>
          <RotateCcw className="size-4" />
          <AlertTitle>This came back incomplete</AlertTitle>
          <AlertDescription>
            {assignment.kind === "TASK" ? (
              <>
                Your instructor marked this as not done. Ask them in the comments below what needs
                changing if you are not sure, then do it again and{" "}
                {/*
                  What to do next differs by who may mark it, and getting this wrong is the whole
                  reason it branches: telling a fellow to mark a task done that only their
                  instructor can mark sends them to look for a button that is not drawn.
                */}
                {taskIsSelfMarked(assignment) ? "mark it done" : "let them know"}.
              </>
            ) : (
              <>
                Push your improved work to the same pull request. An{" "}
                <strong>Ask for another review</strong> button then appears at the top of this
                panel; your instructor does not look again until you press it.
              </>
            )}
          </AlertDescription>
        </Alert>
      ) : null}

      {/*
        Said where somebody gets stuck. The commonest moment to have a question is before starting,
        and a tab nobody has opened is not an affordance.
      */}
      <p className="text-sm text-muted-foreground">
        Stuck, or not sure what is being asked?{" "}
        <button
          type="button"
          onClick={onOpenComments}
          className="font-medium text-foreground underline underline-offset-2"
        >
          Ask your instructor
        </button>
        .
      </p>
    </div>
  );
}
/**
 * The form, or the choice between two forms.
 *
 * **One method is the ordinary case and draws no chooser at all.** A Drive assignment, and every
 * self-directed one an instructor ticked a single way in for, gets exactly the form it always
 * got — the control that offers a choice appears only where there is a choice, because a picker
 * with one option is a question with one answer.
 *
 * **Both methods is what this exists for.** A choose-your-own-path assignment takes a reflection
 * as a document, as a deck, or as a two-minute recording, and the fellow decides which. The two
 * forms are the same two components used unchanged; all this adds is which one is showing.
 *
 * It opens on the way the work was last handed in, so a fellow returning to correct a link finds
 * the link form rather than being asked again. Before anything is handed in it opens on the link,
 * matching the order the choices are offered in and the default the authoring form starts from.
 */
/**
 * The whole of a task's interface: one button, and a line saying where it stands.
 *
 * **Not a form, because there is nothing to fill in.** Every sibling below collects something —
 * a URL, a file — and the act of handing in is a side effect of that. Here the act is the whole
 * thing, so what a task needs is a button and a sentence, and reusing a form to hold them would
 * mean a submit handler for an empty payload.
 *
 * Three states, and every one of them is drawn: not marked, done, and sent back by an instructor.
 * The third shows the same button as the first and nothing else, because the alert beneath this
 * already says what happened — two explanations of one fact, a few lines apart, is how a screen
 * comes to look like it is arguing with itself.
 */
function TaskCompletion({
  assignment,
  submission,
}: {
  assignment: Assignment;
  submission: Submission | null;
}) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const mark = useMutation(trpc.submissions.markTask.mutationOptions(settled()));

  /*
    `isComplete` rather than the status, because the status is `GRADED` for both of the two
    verdicts and says nothing about which. The column is the verdict, and null is the third
    state: nobody has said anything yet.
  */
  const done = submission?.isComplete === true;

  /*
    Whether this fellow may set the verdict at all. The same function `markTask` refuses with, so
    there is no state where the button is drawn and the press is rejected.
  */
  const mayMark = taskIsSelfMarked(assignment);

  /*
    A task somebody else settles. Said rather than left as an absent button, which is the rule the
    locked hand-in notice above follows for the same reason: a fellow who came here to mark
    something done needs to know who does mark it, not to find nothing and wonder whether the page
    is broken.
  */
  if (!mayMark) {
    return (
      <div className={cn(panelSurface, "flex flex-col gap-2 p-4")}>
        <p className="text-sm font-medium">
          {done ? "Your instructor marked this done" : "Your instructor marks this one"}
        </p>
        <p className="text-sm text-muted-foreground">
          {done ? (
            <>
              Marked done
              {submission?.gradedAt ? ` on ${formatDate(submission.gradedAt)}` : ""}. Nothing else
              to do.
            </>
          ) : (
            <>
              There is nothing to hand in. Do it, then let your instructor know; they mark it once
              they have checked it.
            </>
          )}
        </p>
      </div>
    );
  }

  return (
    <div className={cn(panelSurface, "flex flex-col gap-3 p-4")}>
      <p className="text-sm font-medium">
        {done ? "You marked this done" : "When you have done it"}
      </p>

      {done ? (
        <>
          <p className="text-sm text-muted-foreground">
            {/*
              Who and when. On a team the "who" matters — any member marks it for everybody, so a
              member reading this may not be the one who pressed it, and the panel does not know
              which member is reading. `handedInBy` is the member who marked it and is null for a
              task somebody does alone, which is the case the second sentence covers.
            */}
            {assignment.teamSetId !== null && submission?.handedInBy ? (
              <>
                Marked done by{" "}
                <span className="font-medium text-foreground">
                  {submission.handedInBy.displayName ?? "a teammate"}
                </span>{" "}
                on {formatDate(submission.gradedAt)}. It counts for the whole team.
              </>
            ) : (
              <>Marked done on {formatDate(submission?.gradedAt)}.</>
            )}
          </p>
          {/*
            The undo, and deliberately quiet: it is the rarer of the two acts and the one nobody
            should press by accident. Taking back a mark returns the task to nobody having said
            anything, which puts it back on the due-date lists — it does not record that it was
            not done, which is a thing only an instructor says.
          */}
          <div>
            <Button
              variant="outline"
              size="sm"
              disabled={mark.isPending}
              onClick={() => mark.mutate({ assignmentId: assignment.id, done: false })}
            >
              Mark as not done
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            There is nothing to hand in. Mark it done and your instructor will see it.
            {assignment.teamSet ? " One member marking it counts for the whole team." : ""}
          </p>
          <div>
            <Button
              disabled={mark.isPending}
              onClick={() => mark.mutate({ assignmentId: assignment.id, done: true })}
            >
              <CheckCheck data-icon="inline-start" />
              Mark as done
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * One thing the student attached, with the button that takes it back off.
 *
 * The row itself is the same element the instructor's review screen draws — `UploadedFileRow` for
 * a file, `SubmittedDocumentRow` for a link — so a student sees their work exactly as it will be
 * read. What is added here is Remove, which is the half of the list a student manages.
 *
 * **No confirmation dialog.** It is one item of a visible list, re-attaching is the form directly
 * below, and a dialog on every removal would be four presses to fix a photograph uploaded upside
 * down. What is worth saying is said by the server instead: once an instructor has started
 * reading, removal is refused and the notice explains why.
 */
function AttachmentRow({
  artifact,
  lateness,
  driveKind,
  removable,
}: {
  artifact: Submission["artifacts"][number];
  /** On time, extended, or late — decided once by the panel and passed down. */
  lateness: Lateness;
  /** A Drive assignment handed out a template, so its links are "the file you submitted". */
  driveKind: boolean;
  removable: boolean;
}) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const remove = useMutation(
    trpc.submissions.removeArtifact.mutationOptions(settled({ onError: shownInPlace })),
  );

  return (
    <div className="flex flex-col gap-1">
      {artifact.kind === "FILE" ? (
        <UploadedFileRow
          artifactId={artifact.id}
          filename={artifact.uploadFilename ?? "Attachment"}
          sizeBytes={artifact.uploadSizeBytes}
          lateness={lateness}
        />
      ) : (
        <SubmittedDocumentRow
          url={artifact.url ?? ""}
          label={driveKind ? "The file you submitted" : "The work you submitted"}
          lateness={lateness}
        />
      )}

      {removable && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={remove.isPending}
            onClick={() => remove.mutate({ artifactId: artifact.id })}
          >
            <X data-icon="inline-start" />
            {remove.isPending ? "Removing…" : "Remove"}
          </Button>
          {remove.error && (
            <p className="text-sm text-destructive" role="alert">
              {remove.error.message}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The forms that add to what a submission holds.
 *
 * Both are offered at once where the assignment accepts both, stacked rather than behind a
 * chooser: they are two ways of adding to one list rather than two answers to one question, and a
 * student attaching a document *and* a photograph needs both without pressing anything first.
 *
 * Which are offered comes from the assignment rather than from its kind, because one kind answers
 * this three ways — see `handInMethodsFor`.
 */
function HandInForms({
  assignment,
  submission,
  mode,
}: {
  assignment: Assignment;
  submission: Submission | null;
  mode: Exclude<HandInMode, "locked">;
}) {
  const methods = handInMethodsFor(assignment);
  const takesLink = methods.includes("LINK");
  const takesFile = methods.includes("FILE");
  const held = submission?.artifacts.length ?? 0;

  /*
    At the limit the forms go away and the sentence says why. An act that is offered and then
    refused is worse than one that is visibly unavailable, and the way out — remove something — is
    the list directly above.
  */
  if (held >= MAX_SUBMISSION_ARTIFACTS) {
    return (
      <p className="text-sm text-muted-foreground">
        This submission holds the maximum of {MAX_SUBMISSION_ARTIFACTS} attachments. Remove one to
        add another.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {takesLink && <AddLinkForm assignmentId={assignment.id} kind={assignment.kind} />}
      {takesFile && (
        <UploadWorkForm
          assignmentId={assignment.id}
          acceptedFileTypes={assignment.acceptedFileTypes}
          // How many more this submission will take, so choosing eleven files is refused at the
          // picker rather than after ten of them have climbed a home connection.
          remaining={MAX_SUBMISSION_ARTIFACTS - held}
        />
      )}

      {/*
        What another hand-in means once a grade exists. `handInMode` already labels the panel a
        resubmission, so this says only the part the list makes newly true: what is reviewed again
        is everything attached, not the one thing just added.
      */}
      {mode === "resubmit" && (
        <p className="text-xs text-muted-foreground">
          Adding or removing anything asks your instructor to look at the new set.
        </p>
      )}
    </div>
  );
}

/**
 * Attaching a link.
 *
 * The whole of the submission signal for a Drive assignment. A repository assignment is observed —
 * the webhook sees the pull request open and records it — and there is nothing to observe here, so
 * pressing this is what puts the work in front of the instructor. Without it, finished work would
 * read as never started.
 *
 * The link is asked for rather than derived, because the student's copy is theirs and this
 * application never saw it created: Google made the copy in their Drive on their request.
 *
 * **A wrong link is fixed by attaching the right one and removing the wrong one**, which is why
 * this form has no notion of what is already there: it adds, and the list above is what edits.
 */
function AddLinkForm({ assignmentId, kind }: { assignmentId: string; kind: AssignmentKind }) {
  const trpc = useTRPC();
  const settled = useServerMutation();
  const [url, setUrl] = React.useState("");

  const add = useMutation(
    trpc.submissions.addLink.mutationOptions(
      settled({
        onError: shownInPlace,
        // Cleared only once the server has it, so a refusal leaves the address in the box to be
        // corrected rather than making the student paste it again.
        onSuccess: () => setUrl(""),
      }),
    ),
  );

  return (
    <form
      className={cn(panelSurface, "flex flex-col gap-2 p-4")}
      onSubmit={(event) => {
        event.preventDefault();
        add.mutate({ assignmentId, url: url.trim() });
      }}
    >
      <label className="text-sm font-medium" htmlFor={`submit-url-${assignmentId}`}>
        {kind === "GOOGLE_DRIVE" ? "Add a link to your file" : "Add a link to your work"}
      </label>

      <p className="text-sm text-muted-foreground">
        {kind === "GOOGLE_DRIVE" ? (
          <>
            Paste the link to <strong>your own copy</strong>, and make sure your instructor can open
            it.
          </>
        ) : (
          <>
            Paste the link to your work and check that your instructor can open it. A private link
            looks like nothing was submitted.
          </>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={`submit-url-${assignmentId}`}
          type="url"
          required
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder={
            kind === "GOOGLE_DRIVE"
              ? "https://docs.google.com/document/d/… or /presentation/d/…"
              : "https://www.canva.com/design/… or https://www.loom.com/share/…"
          }
          className="min-w-0 flex-1 rounded-md border border-input bg-transparent px-3 py-1.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        <Button size="sm" type="submit" disabled={add.isPending || url.trim() === ""}>
          {add.isPending ? "Adding…" : "Add link"}
        </Button>
      </div>
      {add.error && (
        <p className="text-sm text-destructive" role="alert">
          {add.error.message}
        </p>
      )}
    </form>
  );
}

/**
 * Attaching files.
 *
 * **Three steps per file, because the bytes do not come through this application.** `beginUpload`
 * asks whether the file may be handed in and returns an address in the bucket; the browser sends
 * it straight there; `recordUpload` writes down what arrived and puts the work in the instructor's
 * queue. The reason is a limit rather than a preference: a Vercel function may not receive a
 * request body over 4.5MB, so a 6MB scan sent through one is refused by the platform before any
 * code here runs — which is what a student saw before this, as an error nothing on their screen
 * could explain.
 *
 * **Several files at once, sent one after another rather than together.** Choosing three
 * photographs of a whiteboard and pressing Upload once is the ordinary case, and three presses
 * for it would be a worse form. They go in sequence because each one's `recordUpload` is what
 * makes room for the next to be counted against the limit — sending them at the same time would
 * let a browser start more uploads than the submission can hold and have the last of them refused
 * after the bytes had been sent. Sequence also means one progress bar that is telling the truth.
 *
 * **What succeeded stays.** A failure partway leaves the files already attached on the submission
 * and names the one that stopped, because the alternative — unpicking work that is safely stored —
 * would lose a student their upload to fix a message.
 *
 * The consequence to know is the middle step of each file. A connection that drops after the bytes
 * are stored and before they are recorded leaves that file off the list with the bytes already in
 * the bucket. The student sees it missing, which is true, and uploading again works;
 * `reconcile:uploads` removes what was left behind.
 *
 * The size and type are checked here as well as on the server. Not as the guarantee, which is the
 * server's and the bucket's: as the difference between being told immediately and being told after
 * spending a minute uploading 40MB on a phone tether.
 */
function UploadWorkForm({
  assignmentId,
  acceptedFileTypes,
  remaining,
}: {
  assignmentId: string;
  acceptedFileTypes: string[];
  /** How many more attachments this submission will take. Always one or more: at the limit the
   * caller shows a sentence instead of this form. */
  remaining: number;
}) {
  const trpc = useTRPC();
  const settled = useServerMutation();
  const inputId = `upload-${assignmentId}`;
  const [files, setFiles] = React.useState<File[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  /** How much of the file in flight has been sent, or null when nothing is. */
  const [percent, setPercent] = React.useState<number | null>(null);
  /** Which of the chosen files is in flight, one-based, for the label beside the bar. */
  const [sending, setSending] = React.useState(0);

  /*
    The input is uncontrolled — a file input's value cannot be set by script — so clearing the
    chosen files after an upload has to clear the element too, or its label goes on naming files
    that are already attached.
  */
  const inputRef = React.useRef<HTMLInputElement>(null);

  const choose = (chosen: File[]) => {
    setFiles(chosen);
    if (chosen.length === 0) return setError(null);

    if (chosen.length > remaining) {
      return setError(
        remaining === 1
          ? `This submission has room for one more attachment, and you chose ${chosen.length}.`
          : `This submission has room for ${remaining} more attachments, and you chose ` +
              `${chosen.length}.`,
      );
    }

    /*
      Every file checked, and the first refusal reported. Named, because "one of these is the wrong
      kind" about a selection of six is not something a student can act on.
    */
    for (const file of chosen) {
      const check = checkUpload({
        filename: file.name,
        sizeBytes: file.size,
        acceptedTypes: acceptedFileTypes,
      });

      if (!check.ok) {
        return setError(chosen.length === 1 ? check.reason : `${file.name}: ${check.reason}`);
      }
    }

    setError(null);
  };

  /*
    Only the recording mutation refreshes the screen. `beginUpload` records nothing a student can
    see — it hands back an address — and refreshing on it would re-render the page in the middle of
    an upload, for no change.
  */
  const begin = useMutation(trpc.submissions.beginUpload.mutationOptions());
  const record = useMutation(
    trpc.submissions.recordUpload.mutationOptions(settled({ onError: shownInPlace })),
  );

  async function upload(event: React.FormEvent) {
    event.preventDefault();
    if (files.length === 0 || error) return;

    setBusy(true);
    setError(null);

    for (const [index, file] of files.entries()) {
      setSending(index + 1);
      setPercent(0);

      try {
        const destination = await begin.mutateAsync({
          assignmentId,
          filename: file.name,
          sizeBytes: file.size,
        });

        await sendFile({
          url: destination.uploadUrl,
          contentType: destination.contentType,
          file,
          onProgress: setPercent,
        });

        await record.mutateAsync({ assignmentId, path: destination.path, filename: file.name });
      } catch (err) {
        /*
          Every refusal on this path is written for a student — by the two procedures, by the
          bucket through `sendFile`, or by `checkUpload` before any of them — so the message is
          shown rather than replaced with one about a status code. The filename is added where
          several were chosen, because otherwise the sentence does not say which one stopped.
        */
        const said =
          err instanceof Error ? err.message : "That upload did not go through. Try again.";
        setError(files.length === 1 ? said : `${file.name}: ${said}`);
        setBusy(false);
        setPercent(null);
        setSending(0);
        /*
          The files already attached stay attached, and the ones not yet sent are left in the box
          so pressing Upload again retries them along with the one that failed. Re-attaching a file
          that is already on the list is what the student sees and can undo; losing the rest of a
          selection is not.
        */
        return;
      }
    }

    setFiles([]);
    setBusy(false);
    setPercent(null);
    setSending(0);
    if (inputRef.current) inputRef.current.value = "";
  }

  const total = files.reduce((bytes, file) => bytes + file.size, 0);

  return (
    <form className={cn(panelSurface, "flex flex-col gap-2 p-4")} onSubmit={upload}>
      <label className="text-sm font-medium" htmlFor={inputId}>
        Add files
      </label>
      <p className="text-sm text-muted-foreground">
        {describeAcceptedTypes(acceptedFileTypes)}, up to {formatBytes(MAX_UPLOAD_BYTES)} each. You
        can choose more than one. Only you, your team, and your instructors can open them.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={inputId}
          ref={inputRef}
          type="file"
          multiple
          required
          disabled={busy}
          accept={acceptAttributeFor(acceptedFileTypes)}
          onChange={(event) => choose(Array.from(event.target.files ?? []))}
          className="min-w-0 flex-1 rounded-md border border-input bg-transparent px-3 py-1.5 text-sm shadow-xs outline-none file:mr-3 file:rounded file:border-0 file:bg-muted file:px-2 file:py-1 file:text-sm focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50"
        />
        <Button size="sm" type="submit" disabled={busy || files.length === 0 || error !== null}>
          {busy ? "Uploading…" : files.length > 1 ? `Upload ${files.length} files` : "Upload"}
        </Button>
      </div>
      {/*
        A bar while a file is in flight, and what is happening beside it.

        `percent === 100` is not "done" — it is every byte handed to the network, with
        `recordUpload` still to come — so the label says what is actually happening rather than
        sitting on "100%" for a beat and looking stuck. Where several were chosen it also says
        which one, because a bar that returns to zero four times with no explanation reads as a
        failure and a retry.
      */}
      {percent !== null && (
        <div className="flex flex-col gap-1" aria-live="polite">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-150"
              style={{ width: `${percent}%` }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {files.length > 1 ? `File ${sending} of ${files.length} — ` : ""}
            {percent < 100 ? `uploading ${percent}%` : "finishing up…"}
          </p>
        </div>
      )}
      {files.length > 0 && !error && percent === null && (
        <p className="text-xs text-muted-foreground">
          {files.length === 1
            ? `${files[0]!.name} — ${formatBytes(files[0]!.size)}`
            : `${files.length} files — ${formatBytes(total)} in total`}
        </p>
      )}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * Asks for another review.
 *
 * Deliberately an explicit act rather than something a push implies. A student pushing
 * commits after a grade is ordinary — they may be tidying up, or not finished — and
 * treating every push as a request would fill the instructor's queue with work nobody
 * asked to have reviewed.
 */
function RequestReviewButton({
  submissionId,
  disabled = false,
  className,
}: {
  submissionId: string;
  disabled?: boolean;
  className?: string;
}) {
  const trpc = useTRPC();
  const settled = useServerMutation();

  const declare = useMutation(
    trpc.submissions.declareResubmission.mutationOptions(settled({ onError: shownInPlace })),
  );

  return (
    <div className={cn("flex flex-col items-start gap-1", className)}>
      <Button
        size="sm"
        disabled={disabled || declare.isPending}
        onClick={() => declare.mutate({ submissionId })}
      >
        {declare.isPending ? "Sending…" : "Ask for another review"}
      </Button>
      {declare.error && (
        <p className="text-sm text-destructive" role="alert">
          {declare.error.message}
        </p>
      )}
    </div>
  );
}

/** Whether the repository holds commits newer than the one the feedback describes. */
function pushedSinceGrading(submission: Submission): boolean {
  return (
    submission.gradedHeadSha != null &&
    submission.headSha != null &&
    submission.headSha !== submission.gradedHeadSha
  );
}

function RepoLinks({
  submission,
  dueAt,
}: {
  submission: Submission;
  /** The class deadline, which the note beside the pull request is measured against. */
  dueAt: Date | null;
}) {
  if (!submission.repoUrl && !submission.prUrl) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {submission.repoUrl && (
        <a
          href={submission.repoUrl}
          target="_blank"
          rel="noreferrer"
          className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
        >
          <GitBranch data-icon="inline-start" />
          Your repository
          <ExternalLink data-icon="inline-end" />
        </a>
      )}
      {submission.prUrl && (
        <a
          href={submission.prUrl}
          target="_blank"
          rel="noreferrer"
          className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}
        >
          <GitPullRequest data-icon="inline-start" />
          Your pull request{latenessNote(dueAt, submission)}
          <ExternalLink data-icon="inline-end" />
        </a>
      )}
    </div>
  );
}
interface FeedbackRound {
  key: string;
  number: number;
  gradedAt: Date | null;
  earned: number | null;
  possible: number | null;
  /** The round's opening, read before the sections. Null on a round written before rounds had one. */
  summaryMarkdown: string | null;
  sections: {
    sectionKey: string | null;
    label: string | null;
    /** The heading the section is listed under, or null for a section that stands alone. */
    heading: string | null;
    sectionType: string;
    reportMarkdown: string | null;
    scoreEarned: number | null;
    scorePossible: number | null;
  }[];
}

/**
 * The student's feedback history, oldest first.
 *
 * Each approved draft is one round. A resubmission is graded afresh rather than as an
 * edit of the first attempt, so the rounds accumulate and reading them in order is what
 * shows what changed.
 *
 * The fallback covers a submission graded before drafts existed, or graded by hand:
 * `feedbackMarkdown` on the submission is then the only copy of the feedback, and
 * dropping it would silently lose a student's grade.
 */
function feedbackRounds(submission: Submission): FeedbackRound[] {
  if (submission.gradingDrafts.length > 0) {
    return submission.gradingDrafts.map((draft, index) => ({
      key: draft.id,
      number: index + 1,
      gradedAt: draft.approvedAt,
      earned: sumOrNull(draft.sections.map((s) => s.scoreEarned)),
      possible: sumOrNull(draft.sections.map((s) => s.scorePossible)),
      summaryMarkdown: draft.summaryMarkdown,
      sections: draft.sections,
    }));
  }

  if (!submission.feedbackMarkdown) return [];

  return [
    {
      key: "submission",
      number: 1,
      gradedAt: submission.gradedAt,
      earned: submission.finalScore,
      possible: submission.finalScorePossible,
      summaryMarkdown: null,
      sections: [
        {
          sectionKey: null,
          label: null,
          heading: null,
          sectionType: "feedback",
          reportMarkdown: submission.feedbackMarkdown,
          scoreEarned: submission.finalScore,
          scorePossible: submission.finalScorePossible,
        },
      ],
    },
  ];
}

/**
 * Null if any part is missing, because a partial sum is worse than no total. Rounded by the rule
 * the comment's title and the recorded score use, so this page states the figure they do.
 */
function sumOrNull(values: (number | null)[]): number | null {
  if (values.length === 0 || values.some((v) => v == null)) return null;
  return roundPoints(values.reduce((total: number, v) => total + v!, 0));
}

function FeedbackHistory({
  rounds,
  comments,
  now,
  onRespond,
}: {
  rounds: FeedbackRound[];
  /** The whole conversation. Each card takes the part of it that names its own round. */
  comments: readonly Comment[];
  now: Date;
  onRespond: (round: FeedbackRound) => void;
}) {
  const latest = rounds[rounds.length - 1];

  return (
    <div className="flex flex-col gap-3">
      {rounds.map((round) => (
        <FeedbackRoundCard
          key={round.key}
          round={round}
          isLatest={round.key === latest.key}
          multiRound={rounds.length > 1}
          comments={comments}
          now={now}
          onRespond={onRespond}
        />
      ))}
    </div>
  );
}

function FeedbackRoundCard({
  round,
  isLatest,
  multiRound,
  comments,
  now,
  onRespond,
}: {
  round: FeedbackRound;
  isLatest: boolean;
  multiRound: boolean;
  comments: readonly Comment[];
  now: Date;
  onRespond: (round: FeedbackRound) => void;
}) {
  // The most recent round is open; earlier ones collapse so the history stays readable
  // without being hidden.
  const [open, setOpen] = React.useState(isLatest);
  const percent = scorePercent(round.earned, round.possible);

  const header = (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">
          {multiRound ? `Review ${round.number}` : "Instructor feedback"}
        </span>
        {round.gradedAt && (
          <span className="text-xs text-muted-foreground">{formatDate(round.gradedAt)}</span>
        )}
      </div>
      {round.earned != null && (
        <div className="flex items-center gap-2 text-sm whitespace-nowrap">
          <span className="font-medium tabular-nums">
            {round.earned}/{round.possible}
          </span>
          <span className="text-muted-foreground">{formatPercent(percent)}</span>
        </div>
      )}
    </div>
  );

  const body = (
    <>
      <RoundSections round={round} />
      {/* The conversation about this round, under it and also in the thread. */}
      <RoundComments round={round} comments={comments} now={now} onRespond={onRespond} />
    </>
  );

  if (isLatest) {
    return (
      <div className={cn(panelSurface, "p-4")}>
        <div className="mb-3">{header}</div>
        <Separator className="mb-3" />
        {body}
      </div>
    );
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="rounded-lg border border-border bg-background">
        <CollapsibleTrigger className="group flex w-full items-center gap-2 p-4 text-left">
          {header}
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-90"
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="border-t border-border p-4">{body}</div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

/**
 * What was said about one round of feedback, and the way to say something about it.
 *
 * The filter lives here and nowhere else, so this card and the thread cannot disagree about what
 * "about this round" means. The round badge is suppressed, since the heading above says it.
 *
 * **No composer here**: the button carries the round to the one composer on the Comments tab,
 * where it shows as a clearable chip. One place a comment is written, and one draft.
 */
function RoundComments({
  round,
  comments,
  now,
  onRespond,
}: {
  round: FeedbackRound;
  comments: readonly Comment[];
  now: Date;
  onRespond: (round: FeedbackRound) => void;
}) {
  // The fallback round names no draft, so nothing can point at it — see `feedbackRounds`.
  const mine = round.key === "submission" ? [] : comments.filter((c) => c.round?.id === round.key);

  return (
    <div className="mt-5 flex flex-col gap-3 border-t border-border pt-4">
      {mine.length > 0 && (
        <>
          <h4 className="text-sm font-semibold">About this feedback</h4>
          <CommentList comments={mine} now={now} showRound={false} />
        </>
      )}

      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        onClick={() => onRespond(round)}
      >
        <MessageSquare data-icon="inline-start" />
        {mine.length > 0 ? "Add a comment" : "Respond to this feedback"}
      </Button>
    </div>
  );
}

/**
 * A round's summary and sections. The summary opens the round; each section is scored and
 * reported separately, so they are headed separately — except where there is only one section
 * and no summary, which needs no heading to tell it apart from itself.
 *
 * Sections sharing a heading are listed under it, with the heading and its subtotal written once,
 * at the heading's first appearance: the rule the pull request comment follows, so a fellow reads
 * the same grouping in both places.
 */
function RoundSections({ round }: { round: FeedbackRound }) {
  const summary = round.summaryMarkdown?.trim() ?? "";
  const single = round.sections.length === 1 && summary === "";

  const headingOf = (section: FeedbackRound["sections"][number]) =>
    section.heading?.trim() ? section.heading : null;
  const groups = new Map<string, FeedbackRound["sections"]>();
  for (const section of round.sections) {
    const heading = headingOf(section);
    if (heading !== null) groups.set(heading, [...(groups.get(heading) ?? []), section]);
  }

  const blocks: React.ReactNode[] = [];
  const written = new Set<string>();
  round.sections.forEach((section, index) => {
    const heading = headingOf(section);
    if (heading === null) {
      blocks.push(
        <RoundSection
          key={section.sectionKey ?? `${section.sectionType}-${index}`}
          section={section}
          showHeader={!single}
        />,
      );
      return;
    }

    if (written.has(heading)) return;
    written.add(heading);
    const members = groups.get(heading) ?? [];
    const subtotal = rowTotals(
      members.map((member) => ({
        scoreEarned: member.scoreEarned,
        scorePossible: member.scorePossible ?? 0,
      })),
    );
    blocks.push(
      <div key={`heading-${heading}`} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-1">
          <h4 className="font-semibold">{heading}</h4>
          {subtotal.earned !== null && (
            <span className="text-sm font-medium tabular-nums">
              {subtotal.earned}/{subtotal.possible}
            </span>
          )}
        </div>
        <div className="flex flex-col gap-5 pl-4">
          {members.map((member, memberIndex) => (
            <RoundSection
              key={member.sectionKey ?? `${member.sectionType}-${memberIndex}`}
              section={member}
              showHeader
            />
          ))}
        </div>
      </div>,
    );
  });

  return (
    <div className="flex flex-col gap-5">
      {summary !== "" && <Markdown content={summary} />}
      {blocks}
    </div>
  );
}

/** One section of a round: its label and score, then what was written about it. */
function RoundSection({
  section,
  showHeader,
}: {
  section: FeedbackRound["sections"][number];
  showHeader: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      {showHeader && (
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h5 className="text-sm font-semibold">
            {section.label ?? sectionLabel(section.sectionType)}
          </h5>
          {section.scoreEarned != null && (
            <span className="text-sm tabular-nums text-muted-foreground">
              {section.scoreEarned}/{section.scorePossible}
            </span>
          )}
        </div>
      )}
      {section.reportMarkdown ? (
        <Markdown content={section.reportMarkdown} />
      ) : (
        <p className="text-sm text-muted-foreground">
          No written feedback was recorded for this section.
        </p>
      )}
    </div>
  );
}
