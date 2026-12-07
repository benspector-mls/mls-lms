import { Suspense } from "react";

import { InvitesTab, StaffAdmin } from "@/components/admin/staff-admin";
import { PageFallback } from "@/components/list-states";
import { getQueryClient, trpc } from "@/trpc/server";

/**
 * The invitations that grant staff access. Admins only. The Invitations tab of the Staff screen;
 * People is the bare `/admin` address.
 *
 * Not gated here, for the reason `/admin` records: both reads are `adminProcedure`, so an
 * instructor who guesses this URL is refused by the procedures.
 *
 * `cacheComponents` is enabled, so the reads happen in an async child behind Suspense rather than
 * in the page itself.
 */
export default function InvitationsPage() {
  return (
    <Suspense fallback={<PageFallback rows={6} width="4xl" />}>
      <Invitations />
    </Suspense>
  );
}

async function Invitations() {
  const queryClient = getQueryClient();

  // The people as well as the invitations, because the screen's heading counts both.
  const [people, invites] = await Promise.all([
    queryClient.fetchQuery(trpc.staff.people.queryOptions()),
    queryClient.fetchQuery(trpc.staff.invites.queryOptions()),
  ]);

  /*
    Read once, here, and passed down, so every "expires in 3 days" on the screen is measured from
    the same instant — two invitations created a second apart must not disagree about whether they
    have expired. Safe in this position because the render is already dynamic.
  */
  return (
    <StaffAdmin people={people} invites={invites} active="invitations">
      <InvitesTab invites={invites} now={new Date()} />
    </StaffAdmin>
  );
}
