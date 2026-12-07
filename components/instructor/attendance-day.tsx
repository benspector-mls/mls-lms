"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Clock,
  Copy,
  ExternalLink,
  Flag,
  KeyRound,
  MessageSquarePlus,
  MonitorPlay,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  Users,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { EditSession } from "@/components/instructor/attendance-session-edit";
import { EmptyState } from "@/components/list-states";
import { AttendanceStatusBadge } from "@/components/status-badge";
import { TestStudentBadge } from "@/components/test-student-badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useServerMutation } from "@/hooks/use-server-mutation";
import { runPool } from "@/lib/concurrency";
import { splitForCorrection, type GridRow } from "@/lib/attendance/grid";
import { attendancePresentHref, programStudentHref } from "@/lib/links";
import { displayNameOf, initials } from "@/lib/people";
import { formatSchoolDay, formatSchoolTime } from "@/lib/school-time";
import { attendanceSourceLabel, formatDateTime } from "@/lib/status";
import { cn } from "@/lib/utils";
import { useTRPC } from "@/trpc/client";
import type { RouterOutputs } from "@/trpc/types";

/**
 * One morning's check-in: who is here, and what to fix before forgetting.
 *
 * **The one instructor screen in this application that polls.** Every other one is server-rendered
 * and refreshed by `useServerMutation`, which is right when a screen changes because *you* changed
 * it. This one changes because twenty-five other people are doing something, so it re-reads while
 * the session is open and stops the moment it closes. A socket would be a realtime dependency
 * bought for a screen somebody watches for the first half hour of the day.
 *
 * **The status buttons deliberately do not use `useServerMutation`.** Its `router.refresh()`
 * re-renders a server component per press, and working down a list of unresolved fellows is six or
 * twenty-seven presses — enough that the screen would stutter under its own correctness. Here the
 * polled query is the source of truth and each press invalidates it. The session controls at the
 * top *do* use it, because starting and ending a session changes the server-rendered frame.
 */

type Grid = RouterOutputs["attendance"]["grid"];

/**
 * How often the board re-reads while a session is open, at two speeds.
 *
 * **Fast while people are arriving, slow for the rest of the day.** Five seconds is the right
 * answer to the only question this screen is asked at speed — "is everybody in yet" — and it is a
 * ridiculous answer to the eight hours after that, when what arrives is the occasional late fellow.
 * Check-in used to close after ninety minutes, so a single fast interval was self-limiting; a
 * day-long window makes it 5,760 requests for a board nobody is reading.
 *
 * **What the slow speed costs is nothing an instructor notices**, because polling is not how their
 * own work reaches the screen. Each status press invalidates the query directly (see below), so a
 * correction appears at once. Polling only ever reports what *other* people did — a fellow typing
 * the code, a co-teacher fixing a row — and a minute is well inside the time either takes to
 * matter.
 *
 * Measured from `startedAt` rather than from anything about the rows. "Poll fast while somebody is
 * still unaccounted for" reads better and is the wrong rule: one fellow absent all day would hold
 * the screen at full speed all day, which is exactly the case worth avoiding.
 */
const POLL_FAST_MS = 5000;
const POLL_SLOW_MS = 60_000;

/** How long after check-in opens the board stays at `POLL_FAST_MS`. */
const ARRIVAL_MINUTES = 30;

export function AttendanceDay({ data }: { data: Grid }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const settled = useServerMutation();
  const programId = data.program.id;

  /*
    Seeded from the server render, so the first paint has the grid rather than a spinner — the
    page already fetched this payload. Polling only while a session is open; `false` stops it, and
    the eight-hour backstop guarantees that eventually happens even if nobody presses end, so a
    tab left open overnight is not a query a minute until morning.
  */
  const grid = useQuery({
    ...trpc.attendance.grid.queryOptions({ programId, day: data.day }),
    initialData: data,
    refetchInterval: (query) => {
      const session = query.state.data?.session;

      /*
        Slowly while a code exists and check-in has not opened. For a prepared day the thing worth
        noticing is a co-teacher pressing start; for a scheduled one it is the window opening on
        its own, which changes every control on this screen with nobody having touched it.
      */
      if (session?.state === "pending" || session?.state === "scheduled") return POLL_SLOW_MS;
      if (session?.state !== "open") return false;

      const arrivalEndsAt = session.startedAt.getTime() + ARRIVAL_MINUTES * 60 * 1000;
      return Date.now() < arrivalEndsAt ? POLL_FAST_MS : POLL_SLOW_MS;
    },
    staleTime: 0,
  });

  const view = grid.data;
  const session = view.session;

  const start = useMutation(
    trpc.attendance.start.mutationOptions(
      settled({
        onSuccess: (result) => {
          // A past day in a scheduled program is closed the moment it is made, so "open" would be
          // wrong about it; what the instructor does next on either kind is record the day.
          toast.success(
            !result.started
              ? "Check-in was already open for today."
              : view.isPast
                ? `${formatSchoolDay(view.day)} is ready to record.`
                : "Check-in is open.",
          );
          if (result.swept.length > 0) {
            toast.info(
              `Closed ${result.swept.length} earlier ${
                result.swept.length === 1 ? "session" : "sessions"
              } nobody had ended.`,
            );
          }
        },
      }),
    ),
  );

  const prepare = useMutation(
    trpc.attendance.prepare.mutationOptions(
      settled({
        onSuccess: (result) => {
          toast.success(
            result.prepared
              ? "The code is ready. Fellows cannot check in until you start check-in."
              : "Today already has a code.",
          );
          if (result.swept.length > 0) {
            toast.info(
              `Closed ${result.swept.length} earlier ${
                result.swept.length === 1 ? "session" : "sessions"
              } nobody had ended.`,
            );
          }
        },
      }),
    ),
  );

  const end = useMutation(
    trpc.attendance.endSession.mutationOptions(
      settled({
        onSuccess: (result) => {
          toast.success(
            result.alreadyEnded
              ? "That session was already ended."
              : `Check-in closed. ${result.absent} marked absent.`,
          );
        },
      }),
    ),
  );

  const extend = useMutation(
    trpc.attendance.extend.mutationOptions(
      settled({ onSuccess: () => toast.success("Another 30 minutes.") }),
    ),
  );

  const reopen = useMutation(
    trpc.attendance.reopen.mutationOptions(
      settled({
        onSuccess: (result) =>
          toast.success(
            `Check-in reopened. ${result.absencesRemoved} recorded absence${
              result.absencesRemoved === 1 ? "" : "s"
            } cleared.`,
          ),
      }),
    ),
  );

  const remove = useMutation(
    trpc.attendance.deleteSession.mutationOptions(
      settled({ onSuccess: () => toast.success("That session is gone.") }),
    ),
  );

  /** The fellows ticked for a status, by enrollment. */
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set());
  const [applying, setApplying] = React.useState(false);

  /*
    Read through the rows rather than the set alone, so a fellow removed from the roster while
    ticked is neither counted in the bar nor sent a status.
  */
  const selectedRows = view.rows.filter((row) => selected.has(row.enrollmentId));

  const toggle = (enrollmentIds: string[], on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const id of enrollmentIds) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const setStatus = useMutation(trpc.attendance.setStatus.mutationOptions());

  /*
    One `setStatus` per fellow, so a status given to five fellows at once is saved exactly as five
    presses of the row buttons would save it. A fellow whose request fails stays ticked and keeps
    the status it had, so pressing the status again retries only those.

    A fellow who already has the status is skipped, as the row's own button for it cannot be
    pressed: rewriting it would turn a self check-in into an instructor's mark and erase its note.

    Four at a time, because each request holds a database transaction, and a whole roster sent at
    once can leave some waiting for a connection until they time out.
  */
  const applyToSelected = async (status: (typeof STATUSES)[number]) => {
    if (!session) return;
    setApplying(true);

    const changing = selectedRows.filter((row) => row.record?.status !== status);
    const results = await runPool(changing, 4, (row) =>
      setStatus.mutateAsync({ sessionId: session.id, enrollmentId: row.enrollmentId, status }),
    );
    const failed = changing.filter((_, index) => results[index]!.status !== "done");
    const saved = changing.length - failed.length;
    const already = selectedRows.length - changing.length;

    setSelected(new Set(failed.map((row) => row.enrollmentId)));
    setApplying(false);
    void queryClient.invalidateQueries({
      queryKey: trpc.attendance.grid.queryKey({ programId, day: view.day }),
    });

    const label = status.toLowerCase();
    const alreadyNote =
      already === 0 ? "" : ` ${already} already ${already === 1 ? "was" : "were"}.`;
    if (failed.length === 0) {
      toast.success(
        `${saved} ${saved === 1 ? "fellow" : "fellows"} marked ${label}.${alreadyNote}`,
      );
    } else {
      // The server's own words for the first refusal, so the instructor can tell a timeout worth
      // retrying from a refusal that will happen again.
      const firstFailure = results.find((result) => result.status === "failed");
      const reason =
        firstFailure?.status === "failed" && firstFailure.error instanceof Error
          ? ` ${firstFailure.error.message}`
          : "";
      toast.error(
        `${saved} marked ${label}; ${failed.length} could not be saved and ` +
          `${failed.length === 1 ? "is" : "are"} still ticked.${reason}`,
      );
    }
  };

  const busy =
    start.isPending ||
    prepare.isPending ||
    end.isPending ||
    extend.isPending ||
    reopen.isPending ||
    remove.isPending ||
    applying;

  const { unresolved, recorded } = splitForCorrection(view.rows);

  return (
    <div className="flex flex-col gap-4">
      {session ? (
        <SessionHeader
          session={session}
          archived={view.program.archived}
          busy={busy}
          programId={programId}
          onStart={() => start.mutate({ programId, day: view.day })}
          onEnd={() => end.mutate({ sessionId: session.id })}
          onExtend={() => extend.mutate({ sessionId: session.id })}
          onReopen={() => reopen.mutate({ sessionId: session.id })}
          onDelete={() => remove.mutate({ sessionId: session.id })}
        />
      ) : (
        <StartCard
          day={view.day}
          isToday={view.isToday}
          isPast={view.isPast}
          archived={view.program.archived}
          hasSchedule={view.program.hasSchedule}
          busy={busy}
          onStart={() => start.mutate({ programId, day: view.day })}
          onPrepare={() => prepare.mutate({ programId, day: view.day })}
        />
      )}

      {/*
        No roster while the session is only prepared. Nobody can have checked in, so every row
        would read "not yet" — and the status buttons beside them are refused by the server until
        check-in opens, so drawing them would be offering an act that does not work yet.
      */}
      {session && session.state !== "pending" && (
        <>
          <Counts counts={view.counts} total={view.rows.length} />

          {view.rows.length === 0 ? (
            <EmptyState
              icon={<Users />}
              title="Nobody is enrolled yet"
              description="Send the join link from the roster. Fellows appear here once they are on it."
            />
          ) : (
            <>
              {selectedRows.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
                  <span className="text-sm font-medium">{selectedRows.length} selected</span>
                  {STATUSES.map((status) => (
                    <Button
                      key={status}
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      className="h-7 px-2 text-xs"
                      onClick={() => void applyToSelected(status)}
                    >
                      {status.charAt(0) + status.slice(1).toLowerCase()}
                    </Button>
                  ))}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    className="ml-auto h-7 px-2 text-xs"
                    onClick={() => setSelected(new Set())}
                  >
                    Clear
                  </Button>
                </div>
              )}
              {unresolved.length > 0 && (
                <RowGroup
                  heading={`Not checked in · ${unresolved.length}`}
                  rows={unresolved}
                  programId={programId}
                  day={view.day}
                  sessionId={session.id}
                  busy={busy}
                  selected={selected}
                  onToggle={toggle}
                />
              )}
              {recorded.length > 0 && (
                <RowGroup
                  heading={`Recorded · ${recorded.length}`}
                  rows={recorded}
                  programId={programId}
                  day={view.day}
                  sessionId={session.id}
                  busy={busy}
                  selected={selected}
                  onToggle={toggle}
                />
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Before anybody has started today.
 *
 * Nothing to configure. Every setting that could have gone here — how long on time lasts, how long
 * the session runs — has a working default and a place to change it afterwards, and a form standing
 * between an instructor and the code at 9:00 is the thing this feature most needs not to be.
 *
 * **Two buttons, and the quiet one is the reason this card changed.** Making the code and opening
 * check-in used to be one press, which meant a code could not go on a whiteboard before class
 * without the lateness clock running while the room was still filling. Start stays the primary
 * button because it is what happens every morning; making the code early is the deliberate act of
 * somebody who is already thinking about the board behind them.
 *
 * Only today gets the choice. A code prepared for a day that has already happened is useless, and
 * `prepare` on the server takes no date for the same reason.
 */
function StartCard({
  day,
  isToday,
  isPast,
  archived,
  hasSchedule,
  busy,
  onStart,
  onPrepare,
}: {
  day: string;
  isToday: boolean;
  isPast: boolean;
  archived: boolean;
  hasSchedule: boolean;
  busy: boolean;
  onStart: () => void;
  onPrepare: () => void;
}) {
  if (archived) {
    return (
      <EmptyState
        icon={<Clock />}
        title="This program has finished"
        description="Its attendance stays readable and exportable, but no new session can be started."
      />
    );
  }

  /*
    A scheduled program reaching this card means the day was removed, or it falls outside the
    program's dates. Either way there is one thing to do and no choice to offer.

    **Except in the past, where the one thing is a different thing.** `prepare` refuses a day that
    has been and gone — a code for it is useless — so offering it there was a button whose only
    outcome was a refusal. Writing such a day up by hand is `start`, exactly as it is for a program
    with no schedule.
  */
  if (hasSchedule && !isPast) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border px-4 py-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm font-medium">{formatSchoolDay(day)} is not a class day</span>
          <span className="text-xs text-muted-foreground">
            It was removed, or it is outside the program&apos;s dates. Adding it uses the
            program&apos;s usual start time; check-in opens two hours before.
          </span>
        </div>
        <Button size="sm" disabled={busy} onClick={onPrepare}>
          <KeyRound data-icon="inline-start" />
          Make a session for this day
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border px-4 py-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium">No check-in yet for {formatSchoolDay(day)}</span>
        <span className="text-xs text-muted-foreground">
          {isToday
            ? "Start check-in to show the code. It works until you end check-in, or for eight hours. Make the code first to write it up before class; nobody can check in until you start."
            : "Start it to record this day by hand."}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {isToday && (
          <Button size="sm" variant="outline" disabled={busy} onClick={onPrepare}>
            <KeyRound data-icon="inline-start" />
            Make the code
          </Button>
        )}
        <Button size="sm" disabled={busy} onClick={onStart}>
          <Play data-icon="inline-start" />
          Start check-in
        </Button>
      </div>
    </div>
  );
}

/**
 * The session's own controls, and the one fact that must not surprise anybody.
 *
 * **The backstop is printed before it bites.** A code that stops working with no warning, in front
 * of a room, is the single failure this design could introduce that the Google Form does not have
 * — so the time is on screen the whole session and Extend is beside it. Once it has lapsed the
 * wording changes and the button becomes Reopen, because those are different acts: one says class
 * is running long, the other says it was closed too soon.
 *
 * **A prepared session says what it cannot do yet.** The code is there to be copied or projected,
 * and the caption names the two facts an instructor is relying on: fellows cannot check in, and
 * lateness will be measured from the moment they press start rather than from now. Nothing else is
 * offered, because every other control here acts on a clock that has not begun.
 */
function SessionHeader({
  session,
  archived,
  busy,
  programId,
  onStart,
  onEnd,
  onExtend,
  onReopen,
  onDelete,
}: {
  session: NonNullable<Grid["session"]>;
  archived: boolean;
  busy: boolean;
  programId: string;
  onStart: () => void;
  onEnd: () => void;
  onExtend: () => void;
  onReopen: () => void;
  onDelete: () => void;
}) {
  const [confirmingDelete, setConfirmingDelete] = React.useState(false);
  const open = session.state === "open";
  const pending = session.state === "pending";
  /** Made from the schedule, with its start still more than two hours away. */
  const scheduled = session.state === "scheduled";

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm font-medium">{formatSchoolDay(session.day)}</span>
          <span className="text-xs text-muted-foreground">
            {pending ? (
              <>
                The code is ready. Fellows cannot check in until you start, and lateness is measured
                from then.
              </>
            ) : scheduled && session.opensAt ? (
              /*
                All three times, which is what a scheduled day has and a prepared one does not.
                Nobody presses anything: the sentence exists so an instructor reading the screen
                at 8:15 knows the code is not broken, it is early.
              */
              <>
                Check-in opens at {formatSchoolTime(new Date(session.opensAt))} · class starts{" "}
                {formatSchoolTime(new Date(session.startedAt))} · the code stops working at{" "}
                {formatSchoolTime(new Date(session.endsAt))}. Nobody needs to press anything.
              </>
            ) : open ? (
              <>
                Open since {formatDateTime(session.startedAt)} · on time until{" "}
                {onTimeUntil(session)} · closes on its own at {formatSchoolTime(session.endsAt)}
              </>
            ) : session.state === "ended" ? (
              <>Ended at {formatDateTime(session.endedAt)}</>
            ) : (
              <>Closed on its own at {formatDateTime(session.endsAt)} — nobody ended it</>
            )}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/*
            Every state but prepared, which has no clock to edit: its start and its backstop are
            both null until somebody presses Start, and the server refuses it in those words. A day
            still to come is the case this is most for — tomorrow's class starting at half past ten
            is known today, and saying so here changes tomorrow rather than the term.
          */}
          {!pending && session.startedAt && session.endsAt && !archived && (
            <EditSession
              sessionId={session.id}
              day={session.day}
              startedAt={session.startedAt}
              endsAt={session.endsAt}
              lateAfterMinutes={session.lateAfterMinutes}
              busy={busy}
            />
          )}

          {pending && (
            <>
              <Button
                size="sm"
                variant="outline"
                render={
                  <a href={attendancePresentHref(programId)} target="_blank" rel="noreferrer" />
                }
              >
                <MonitorPlay data-icon="inline-start" />
                Project the code
                <ExternalLink className="ml-1 size-3" />
              </Button>
              <Button size="sm" disabled={busy} onClick={onStart}>
                <Play data-icon="inline-start" />
                Start check-in
              </Button>
            </>
          )}

          {/*
            A scheduled day has no Start and no End: it opens and closes on its own, and ending it
            before the window would mark the whole roster absent, which the server refuses. What is
            left is putting the code on a screen for the room that is already filling up.
          */}
          {scheduled && (
            <Button
              size="sm"
              variant="outline"
              render={
                <a href={attendancePresentHref(programId)} target="_blank" rel="noreferrer" />
              }
            >
              <MonitorPlay data-icon="inline-start" />
              Project the code
              <ExternalLink className="ml-1 size-3" />
            </Button>
          )}

          {open && (
            <>
              {/*
                A plain anchor, not a `window.open` in a mutation callback. A popup opened after an
                `await` is outside the user gesture that asked for it and browsers block it — which
                would be a silent failure at 9:00 in front of twenty-five people.
              */}
              <Button
                size="sm"
                variant="outline"
                render={
                  <a href={attendancePresentHref(programId)} target="_blank" rel="noreferrer" />
                }
              >
                <MonitorPlay data-icon="inline-start" />
                Project the code
                <ExternalLink className="ml-1 size-3" />
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={onExtend}>
                +30 minutes
              </Button>
              <Button size="sm" disabled={busy} onClick={onEnd}>
                <Square data-icon="inline-start" />
                End check-in
              </Button>
            </>
          )}

          {!open && !pending && !scheduled && !archived && (
            <Button size="sm" variant="outline" disabled={busy} onClick={onReopen}>
              <RotateCcw data-icon="inline-start" />
              Reopen
            </Button>
          )}
        </div>
      </div>

      {(open || pending || scheduled) && (
        <CodeCard sessionId={session.id} endsAt={session.endsAt} />
      )}

      {/*
        Inline rather than a dialog, in the manner of the join link's replace confirmation, and it
        names what would be lost rather than asking "are you sure".
      */}
      {confirmingDelete ? (
        <div className="flex flex-col gap-2 rounded-md border border-amber-500/40 p-3">
          <span className="text-xs text-amber-700 dark:text-amber-300">
            Deletes this session from every fellow&apos;s record and from the export. Use it for a
            session started on the wrong day or a class that did not happen.
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                onDelete();
                setConfirmingDelete(false);
              }}
            >
              Delete this session
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmingDelete(false)}>
              Keep it
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="self-start text-xs text-muted-foreground underline-offset-4 hover:underline"
          onClick={() => setConfirmingDelete(true)}
        >
          <Trash2 className="mr-1 inline size-3" />
          {pending || scheduled ? "Made this by mistake?" : "Started this by mistake?"}
        </button>
      )}
    </div>
  );
}

/**
 * The code, where an instructor can take it without giving up their screen.
 *
 * **This is what a fixed code buys, and the reason it is worth its cost.** The code has to reach the
 * class; it does not have to be *displayed* to the class. An instructor teaching from a shared VS
 * Code window or a slide deck copies four digits from here into the Zoom chat, and the shared screen
 * is never involved — where a rotating code could only be handed over by putting it on screen and
 * leaving it there. A fellow arriving at twenty past reads it out of the chat, and nobody's lesson
 * stops.
 *
 * **Replace is beside it rather than buried**, because a fixed code makes an instructor's judgment
 * the only remedy for a leak. It is worded as what it does and confirmed inline, in the manner of the
 * delete control below: pressing it invalidates the code twenty-five people already have, so it must
 * not be a thing anybody does while aiming for Copy.
 *
 * Reads `attendance.sessionCode` rather than taking the code off the grid payload, so `codeSecret`
 * stays inside the one procedure that already derives from it and `verify:attendance` keeps having
 * one payload to walk.
 */
function CodeCard({ sessionId, endsAt }: { sessionId: string; endsAt: Date | null }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [confirmingReplace, setConfirmingReplace] = React.useState(false);
  const [copied, setCopied] = React.useState(false);

  const code = useQuery({
    ...trpc.attendance.sessionCode.queryOptions({ sessionId }),
    // No interval. The code cannot change on its own now, so the only thing that changes it is the
    // mutation below, which invalidates this itself.
    staleTime: Infinity,
  });

  const replace = useMutation(
    trpc.attendance.rotateCode.mutationOptions({
      onSuccess: () => {
        setConfirmingReplace(false);
        setCopied(false);
        void queryClient.invalidateQueries({
          queryKey: trpc.attendance.sessionCode.queryKey({ sessionId }),
        });
        toast.success("The code is replaced. Give the new one out — the old one no longer works.");
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  const digits = code.data?.code ?? null;

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-background p-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="font-mono text-2xl leading-none font-bold tracking-[0.25em] tabular-nums">
            {digits ?? "————"}
          </span>
          <span className="text-xs text-muted-foreground">
            {endsAt
              ? `Works until ${formatSchoolTime(endsAt)}.`
              : "It will not work until you start check-in, and it will not change when you do."}
          </span>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!digits}
            onClick={() => {
              if (!digits) return;
              /*
                No await and no error branch on the clipboard itself. It can be refused by the
                browser, and the useful fallback when it is refused is the digits already on screen
                beside this button — a toast explaining a permissions model would be worse than the
                code the instructor can read.
              */
              void navigator.clipboard?.writeText(digits);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            }}
          >
            {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>

      {confirmingReplace ? (
        <div className="flex flex-col gap-2 rounded-md border border-amber-500/40 p-3">
          <span className="text-xs text-amber-700 dark:text-amber-300">
            Replacing the code stops the current one working at once, even for fellows typing it
            now. Give the new one out afterwards.
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={replace.isPending}
              onClick={() => replace.mutate({ sessionId })}
            >
              {replace.isPending ? "Replacing…" : "Replace the code"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmingReplace(false)}>
              Keep it
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="self-start text-xs text-muted-foreground underline-offset-4 hover:underline"
          onClick={() => setConfirmingReplace(true)}
        >
          <RefreshCw className="mr-1 inline size-3" />
          Has this code got out?
        </button>
      )}
    </div>
  );
}

/** Only asked of a session whose check-in has opened, which is what `startedAt` being a date says. */
function onTimeUntil(session: { startedAt: Date; lateAfterMinutes: number }): string {
  return formatSchoolTime(
    new Date(session.startedAt.getTime() + session.lateAfterMinutes * 60 * 1000),
  );
}

function Counts({ counts, total }: { counts: Grid["counts"]; total: number }) {
  const cells = [
    { label: "Present", value: counts.present },
    { label: "Late", value: counts.late },
    { label: "Excused", value: counts.excused },
    { label: "Absent", value: counts.absent },
    { label: "Not in", value: counts.unrecorded },
  ];

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
      {cells.map((cell) => (
        <div
          key={cell.label}
          className="flex flex-col gap-0.5 rounded-lg border border-border px-3 py-2"
        >
          <span className="text-lg font-semibold tabular-nums">{cell.value}</span>
          <span className="text-xs text-muted-foreground">{cell.label}</span>
        </div>
      ))}
      <span className="sr-only">{total} fellows on this roster</span>
    </div>
  );
}

/**
 * Two groups rather than one alphabetical list.
 *
 * Whoever needs an instructor's attention floats to the top. The gradebook and the roster both
 * split their tables for the same reason: a distinction worth acting on should not be something
 * the reader has to find by reading carefully.
 */
function RowGroup({
  heading,
  rows,
  programId,
  day,
  sessionId,
  busy,
  selected,
  onToggle,
}: {
  heading: string;
  rows: GridRow[];
  programId: string;
  day: string;
  sessionId: string;
  busy: boolean;
  selected: Set<string>;
  onToggle: (enrollmentIds: string[], on: boolean) => void;
}) {
  const ids = rows.map((row) => row.enrollmentId);
  const allSelected = ids.every((id) => selected.has(id));

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-3 px-3">
        {/* Ticks every row in the group, or clears them all once every row is ticked. */}
        <Checkbox
          checked={allSelected}
          disabled={busy}
          aria-label={`Select everybody under ${heading}`}
          onCheckedChange={(next) => onToggle(ids, next === true)}
        />
        <h3 className="text-sm font-medium text-muted-foreground">{heading}</h3>
      </div>
      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
        {rows.map((row) => (
          <Row
            key={row.enrollmentId}
            row={row}
            programId={programId}
            day={day}
            sessionId={sessionId}
            busy={busy}
            selected={selected.has(row.enrollmentId)}
            onToggle={(on) => onToggle([row.enrollmentId], on)}
          />
        ))}
      </div>
    </section>
  );
}

function Row({
  row,
  programId,
  day,
  sessionId,
  busy,
  selected,
  onToggle,
}: {
  row: GridRow;
  programId: string;
  day: string;
  sessionId: string;
  busy: boolean;
  selected: boolean;
  onToggle: (on: boolean) => void;
}) {
  const name = displayNameOf(row.student, "Unnamed");
  const [editingNote, setEditingNote] = React.useState(false);

  return (
    <div className="flex flex-col gap-2 px-3 py-2">
      {/*
        **The marks keep their width and the name gives way**, which is the opposite of what a
        wrapping row does. A long name used to push the five buttons onto a second line, so the row
        an instructor was aiming at grew to twice the height of its neighbours and every button
        below it moved — while they were working down a list pressing them. Stacked below the name
        only on a narrow screen, where side by side does not fit at all.
      */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <div className="flex min-w-0 items-center gap-3 sm:flex-1">
          <Checkbox
            checked={selected}
            disabled={busy}
            aria-label={`Select ${name}`}
            onCheckedChange={(next) => onToggle(next === true)}
          />
          <Avatar className="size-8 shrink-0">
            <AvatarFallback className="bg-primary/10 text-xs font-medium text-primary">
              {initials(row.student.displayName)}
            </AvatarFallback>
          </Avatar>
          <div className="flex min-w-0 flex-col">
            {/*
              Scrolls rather than ending in an ellipsis, with the bar hidden — the pattern
              `no-scrollbar` exists for, and for its stated reason: a bar drawn inside every name
              adds height to every row and draws a line down the column. The whole name stays
              readable with a swipe, where a truncated one is simply gone.

              The badge is first and inside the scroller, so it is what a reader meets before the
              name rather than something found at the end of one — and the roster's width is spent
              on the same two things in every row.
            */}
            <div className="no-scrollbar flex items-center gap-2 overflow-x-auto">
              {row.student.testStudentNumber !== null && <TestStudentBadge />}
              <a
                href={programStudentHref(programId, row.student.id)}
                className="text-sm font-medium whitespace-nowrap hover:underline"
              >
                {name}
              </a>
            </div>
            <Provenance row={row} />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 sm:shrink-0 sm:flex-nowrap">
          <StatusButtons
            row={row}
            programId={programId}
            day={day}
            sessionId={sessionId}
            busy={busy}
          />
          {/*
            Only once there is a mark to explain. A note is a sentence about a decision, and
            before a status is set there is no decision for it to be about — offering the button
            first would mean writing "hospital appointment" against nothing.
          */}
          {row.record && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              disabled={busy}
              aria-label={row.record.note ? `Edit the note for ${name}` : `Add a note for ${name}`}
              onClick={() => setEditingNote((open) => !open)}
            >
              <MessageSquarePlus />
              {row.record.note ? "Edit note" : "Note"}
            </Button>
          )}
        </div>
      </div>

      {editingNote && row.record && (
        <NoteEditor
          row={row}
          programId={programId}
          day={day}
          sessionId={sessionId}
          busy={busy}
          onDone={() => setEditingNote(false)}
        />
      )}
    </div>
  );
}

/**
 * A sentence about why a mark is what it is.
 *
 * **It writes through `setStatus` with the status the row already has**, rather than through a
 * procedure of its own. A note is not a thing in its own right — it is part of the decision, which
 * is why it lives on the record beside the status and why the audit event for setting one is the
 * same event. The cost is that the note cannot be written before the status, which is the correct
 * order anyway.
 *
 * An empty box clears the note rather than storing an empty string: the field is optional, and
 * `undefined` is what makes the procedure write null.
 */
function NoteEditor({
  row,
  programId,
  day,
  sessionId,
  busy,
  onDone,
}: {
  row: GridRow;
  programId: string;
  day: string;
  sessionId: string;
  busy: boolean;
  onDone: () => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [text, setText] = React.useState(row.record?.note ?? "");

  const save = useMutation(
    trpc.attendance.setStatus.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: trpc.attendance.grid.queryKey({ programId, day }),
        });
        onDone();
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  if (!row.record) return null;
  const status = row.record.status;

  return (
    <form
      className="flex flex-wrap items-center gap-2 pl-18"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({
          sessionId,
          enrollmentId: row.enrollmentId,
          status,
          note: text.trim() || undefined,
        });
      }}
    >
      <Input
        value={text}
        onChange={(event) => setText(event.target.value)}
        maxLength={500}
        autoFocus
        placeholder="Why — a hospital appointment, a late train"
        className="h-7 min-w-0 flex-1 text-xs"
        onKeyDown={(event) => {
          if (event.key === "Escape") onDone();
        }}
      />
      <Button
        type="submit"
        size="sm"
        className="h-7 px-2 text-xs"
        disabled={busy || save.isPending}
      >
        Save
      </Button>
      <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={onDone}>
        Cancel
      </Button>
    </form>
  );
}

/**
 * Where this mark came from, in words.
 *
 * Words rather than a colour or an icon, for the reason the gradebook writes "Not graded" instead
 * of adding a fourth dot to its legend. This is the distinction a compliance reader is checking,
 * and it has to survive being read quickly.
 */
function Provenance({ row }: { row: GridRow }) {
  if (!row.record) {
    return (
      <span className="text-xs text-muted-foreground">
        {row.pending === "not-yet" ? "Not checked in yet" : "No check-in"}
      </span>
    );
  }

  const when = row.record.checkedInAt ? ` at ${formatSchoolTime(row.record.checkedInAt)}` : "";

  return (
    <span className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
      {attendanceSourceLabel(row.record.source, row.record.recordedByName)}
      {when}
      {row.record.note && (
        <span className="inline-flex min-w-0 items-center gap-1 truncate">
          <Flag className="size-3 shrink-0" />
          <span className="truncate">{row.record.note}</span>
        </span>
      )}
    </span>
  );
}

const STATUSES = ["PRESENT", "LATE", "ABSENT", "EXCUSED"] as const;

/**
 * Four buttons, not a dropdown.
 *
 * A dropdown doubles every correction to two clicks, and this control is used six times on an
 * ordinary morning and twenty-seven on the morning the projector fails. The current value is the
 * filled one, so the row also reads as a status without anything else drawing it.
 */
function StatusButtons({
  row,
  programId,
  day,
  sessionId,
  busy,
}: {
  row: GridRow;
  programId: string;
  day: string;
  sessionId: string;
  busy: boolean;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  /*
    Invalidating the one polled query rather than going through `useServerMutation`. Its
    `router.refresh()` re-renders a server component per press, and a morning where the projector
    failed is twenty-seven presses — enough that the screen would stutter under its own
    correctness. Here the polled query is the source of truth and this is the only thing that has
    to change.
  */
  const set = useMutation(
    trpc.attendance.setStatus.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries({
          queryKey: trpc.attendance.grid.queryKey({ programId, day }),
        }),
      onError: (error) => toast.error(error.message),
    }),
  );

  const current = row.record?.status ?? null;

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1">
      {row.record && <AttendanceStatusBadge status={row.record.status} className="sm:hidden" />}
      {STATUSES.map((status) => (
        <Button
          key={status}
          size="sm"
          variant={current === status ? "default" : "outline"}
          disabled={busy || set.isPending}
          className={cn("h-7 px-2 text-xs", current === status && "pointer-events-none")}
          onClick={() => set.mutate({ sessionId, enrollmentId: row.enrollmentId, status })}
        >
          {status.charAt(0) + status.slice(1).toLowerCase()}
        </Button>
      ))}
    </div>
  );
}
