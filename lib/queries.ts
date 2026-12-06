import { cache } from "react";
import { prisma } from "@/lib/db";
import { auth } from "@/auth";
import { formatFcfa, TRACK_LABELS, REAL_WORLD_CONTEXTS } from "@/lib/constants";

// ---------------------------------------------------------------------------
// Session helpers
// ---------------------------------------------------------------------------

export const getCurrentUser = cache(async () => {
  const session = await auth();
  if (!session?.user?.id) return null;
  return prisma.user.findUnique({
    where: { id: session.user.id },
    include: { cohort: true, partner: true },
  });
});

export async function getNotifications(userId: string) {
  const [items, unread] = await Promise.all([
    prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 12 }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  return { items, unread };
}

export function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : [];
}

function trackFilter(userTrack: string | null) {
  return userTrack ? { in: ["ALL", userTrack] } : { equals: "ALL" };
}

// ---------------------------------------------------------------------------
// Learning: full phase → module → lesson tree with per-user progress
// ---------------------------------------------------------------------------

export async function getLearningTree(userId: string, userTrack: string | null) {
  const [phases, done, visibility] = await Promise.all([
    prisma.phase.findMany({
      orderBy: { orderIndex: "asc" },
      include: {
        badge: true,
        modules: {
          where: { track: trackFilter(userTrack) },
          orderBy: { orderIndex: "asc" },
          // The tree view only needs lesson metadata (title/type/duration). Do
          // NOT pull `content`/`aiPrompt`/`objectives` here — that's the full
          // markdown body of every lesson, loaded on each learning-page hit and
          // a major source of DB egress. The lesson page fetches content itself.
          select: {
            id: true,
            title: true,
            track: true,
            orderIndex: true,
            lessons: {
              orderBy: { orderIndex: "asc" },
              select: { id: true, title: true, type: true, duration: true, orderIndex: true },
            },
          },
        },
      },
    }),
    prisma.lessonProgress.findMany({ where: { userId }, select: { lessonId: true } }),
    prisma.visibilitySubmission.findUnique({ where: { userId } }),
  ]);
  const doneSet = new Set(done.map((d) => d.lessonId));

  const tree = phases.map((phase) => {
    const lessons = phase.modules.flatMap((m) => m.lessons);
    const completed = lessons.filter((l) => doneSet.has(l.id)).length;
    return {
      phase,
      totalLessons: lessons.length,
      completedLessons: completed,
      pct: lessons.length ? Math.round((completed / lessons.length) * 100) : 0,
      doneSet,
    };
  });

  // Current lesson = first incomplete lesson across ordered phases.
  let current: { lessonId: string; phaseSlug: string } | null = null;
  outer: for (const t of tree) {
    for (const m of t.phase.modules) {
      for (const l of m.lessons) {
        if (!doneSet.has(l.id)) {
          current = { lessonId: l.id, phaseSlug: t.phase.slug };
          break outer;
        }
      }
    }
  }

  return { tree, doneSet, current, visibility };
}

export async function getLessonForUser(lessonId: string, userId: string) {
  const lesson = await prisma.lesson.findUnique({
    where: { id: lessonId },
    include: { module: { include: { phase: true, lessons: { orderBy: { orderIndex: "asc" } } } } },
  });
  if (!lesson) return null;
  const progress = await prisma.lessonProgress.findUnique({
    where: { userId_lessonId: { userId, lessonId } },
  });
  const siblings = lesson.module.lessons;
  const idx = siblings.findIndex((l) => l.id === lessonId);
  return {
    lesson,
    completed: Boolean(progress),
    prev: idx > 0 ? siblings[idx - 1] : null,
    next: idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1] : null,
  };
}

// ---------------------------------------------------------------------------
// Build streak: consecutive calendar days (Africa/Douala) with any learning
// activity (lesson completed, project submitted, or AI Tutor used), counted
// backward from today with a one-day grace period so it doesn't reset just
// because "today" has no activity logged yet.
// ---------------------------------------------------------------------------

function dayKey(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Douala" }).format(d);
}

function computeStreak(dates: Date[]): number {
  if (dates.length === 0) return 0;
  const days = new Set(dates.map(dayKey));
  const oneDay = 86_400_000;
  let cursor = new Date();
  if (!days.has(dayKey(cursor))) cursor = new Date(cursor.getTime() - oneDay);
  let streak = 0;
  while (days.has(dayKey(cursor))) {
    streak++;
    cursor = new Date(cursor.getTime() - oneDay);
  }
  return streak;
}

// ---------------------------------------------------------------------------
// Student dashboard
// ---------------------------------------------------------------------------

export async function getStudentDashboard(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { cohort: true } });
  if (!user) throw new Error("User not found");

  const [
    { tree, current, visibility },
    badgeCount,
    certCount,
    payoutAgg,
    upcomingEvents,
    openOpps,
    projectsSubmitted,
    recentPosts,
    openOpportunities,
    lessonDates,
    submissionDates,
    tutorDates,
    projectsAwaitingReview,
    projectsNeedingChanges,
    uncelebratedApprovals,
    impactProjects,
    impactOutcomes,
    impactBaseline,
  ] = await Promise.all([
    getLearningTree(userId, user.track),
    prisma.userBadge.count({ where: { userId } }),
    prisma.certificate.count({ where: { userId } }),
    prisma.ledgerEntry.aggregate({ where: { userId, kind: "payout" }, _sum: { amount: true } }),
    prisma.event.findMany({
      where: { startsAt: { gte: new Date() }, audience: { in: ["all", "students"] } },
      orderBy: { startsAt: "asc" },
      take: 4,
    }),
    prisma.opportunity.count({ where: { status: "open" } }),
    prisma.submission.count({ where: { userId } }),
    prisma.post.findMany({
      include: { author: { select: { id: true, name: true, initials: true, avatarBg: true, role: true } } },
      orderBy: [{ pinned: "desc" }, { createdAt: "desc" }],
      take: 3,
    }),
    prisma.opportunity.findMany({
      where: { status: "open" },
      include: { partner: true },
      orderBy: { createdAt: "desc" },
      take: 3,
    }),
    prisma.lessonProgress.findMany({ where: { userId }, select: { completedAt: true } }),
    prisma.submission.findMany({ where: { userId }, select: { createdAt: true } }),
    prisma.aiTutorLog.findMany({ where: { userId }, select: { createdAt: true } }),
    prisma.submission.count({ where: { userId, status: { in: ["submitted", "ai_reviewed"] } } }),
    prisma.submission.count({ where: { userId, status: "changes_requested" } }),
    // Approved projects the student hasn't been congratulated for yet → drives
    // the one-time "project passed" celebration on the dashboard.
    prisma.submission.findMany({
      where: { userId, status: "approved", celebratedAt: null },
      include: { project: { select: { title: true } } },
      orderBy: { updatedAt: "desc" },
    }),
    // Impact profile: light rows only — heavy lists live in getMyImpact.
    prisma.studentProject.findMany({
      where: { userId },
      select: { id: true, title: true, status: true, evidenceLinks: true, externalTested: true, updatedAt: true, celebratedAt: true },
    }),
    prisma.achievement.findMany({
      where: { userId },
      select: { id: true, title: true, kind: true, status: true, updatedAt: true, celebratedAt: true },
    }),
    prisma.impactBaseline.findUnique({ where: { userId }, select: { studentCompletedAt: true } }),
  ]);

  const totalLessons = tree.reduce((s, t) => s + t.totalLessons, 0);
  const doneLessons = tree.reduce((s, t) => s + t.completedLessons, 0);
  const earned = payoutAgg._sum.amount ?? 0;

  const currentPhase = tree.find((t) => t.pct < 100) ?? tree[tree.length - 1] ?? null;
  const currentLesson = current
    ? await prisma.lesson.findUnique({ where: { id: current.lessonId }, include: { module: true } })
    : null;

  const currentPhaseLessons = currentPhase
    ? currentPhase.phase.modules.flatMap((m) =>
        m.lessons.map((l) => ({
          id: l.id,
          title: l.title,
          duration: l.duration,
          status: currentPhase.doneSet.has(l.id)
            ? ("done" as const)
            : current?.lessonId === l.id
              ? ("current" as const)
              : ("upcoming" as const),
        })),
      )
    : [];

  const streak = computeStreak([
    ...lessonDates.map((d) => d.completedAt),
    ...submissionDates.map((d) => d.createdAt),
    ...tutorDates.map((d) => d.createdAt),
  ]);

  // What's waiting on review (or waiting on the student) — surfaced on the
  // dashboard so it's obvious at login without opening the profile.
  const reviewStatus = {
    // "pending" (with review team) | "changes_requested" (student must act) |
    // "approved" | "none" (not submitted yet)
    visibility: (visibility?.status ?? "none") as "pending" | "changes_requested" | "approved" | "none",
    projectsAwaitingReview,
    projectsNeedingChanges,
  };

  // Milestones to celebrate on this visit — an approved visibility phase and/or
  // approved projects the student hasn't been congratulated for yet, plus
  // impact items newly verified by staff.
  const celebrations: (
    | { kind: "visibility"; id: string }
    | { kind: "project"; id: string; title: string; score: number | null }
    | { kind: "impact_project"; id: string; title: string }
    | { kind: "achievement"; id: string; title: string }
  )[] = [];
  if (visibility && visibility.status === "approved" && !visibility.celebratedAt) {
    celebrations.push({ kind: "visibility", id: visibility.id });
  }
  for (const s of uncelebratedApprovals) {
    celebrations.push({ kind: "project", id: s.id, title: s.project.title, score: s.mentorScore });
  }
  for (const p of impactProjects.filter((p) => p.status === "verified" && !p.celebratedAt)) {
    celebrations.push({ kind: "impact_project", id: p.id, title: p.title });
  }
  for (const a of impactOutcomes.filter((a) => a.status === "verified" && !a.celebratedAt)) {
    celebrations.push({ kind: "achievement", id: a.id, title: a.title });
  }

  // Impact profile completeness (5 checks — outcomes deliberately excluded so
  // students never feel pressured to invent wins; see /my-impact).
  const impactActivity = [
    ...impactProjects.map((p) => p.updatedAt.getTime()),
    ...impactOutcomes.map((a) => a.updatedAt.getTime()),
    user.lastOutcomeCheckInAt?.getTime() ?? 0,
  ];
  const lastImpactActivity = impactActivity.length ? Math.max(...impactActivity) : 0;
  const THIRTY_DAYS = 30 * 86_400_000;
  const impactChecks = {
    profiles: Boolean(user.githubUrl && user.linkedinUrl),
    baseline: Boolean(impactBaseline?.studentCompletedAt),
    project: impactProjects.length > 0,
    evidence: impactProjects.some((p) => Array.isArray(p.evidenceLinks) && (p.evidenceLinks as unknown[]).length > 0),
    fresh: lastImpactActivity > Date.now() - THIRTY_DAYS,
  };
  const impactCompletionPct = Math.round(
    (100 * Object.values(impactChecks).filter(Boolean).length) / Object.keys(impactChecks).length,
  );
  const impact = {
    completionPct: impactCompletionPct,
    projectCount: impactProjects.length,
    outcomeCount: impactOutcomes.length,
    changesRequested:
      impactProjects.filter((p) => p.status === "changes_requested").length +
      impactOutcomes.filter((a) => a.status === "changes_requested").length,
  };

  return {
    user,
    progressPct: user.progressPercentage,
    reviewStatus,
    celebrations,
    impact,
    stats: {
      lessonsDone: doneLessons,
      lessonsTotal: totalLessons,
      badges: badgeCount,
      certificates: certCount,
      earned,
      earnedLabel: formatFcfa(earned),
      openOpportunities: openOpps,
      projectsSubmitted,
      streak,
    },
    currentPhase,
    currentPhaseLessons,
    currentLesson,
    upcomingEvents,
    recentPosts,
    openOpportunities,
    trackLabel: user.track ? TRACK_LABELS[user.track] : "—",
  };
}

// ---------------------------------------------------------------------------
// Tutor
// ---------------------------------------------------------------------------

export async function getTutorData(userId: string, userTrack: string | null) {
  const [{ current }, logs] = await Promise.all([
    getLearningTree(userId, userTrack),
    prisma.aiTutorLog.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 20 }),
  ]);
  const currentLesson = current
    ? await prisma.lesson.findUnique({ where: { id: current.lessonId } })
    : null;

  const recent = [...logs].reverse().slice(-2);
  const seedMessages =
    recent.length > 0
      ? recent.flatMap((l) => [
          { role: "user" as const, text: l.prompt },
          { role: "bot" as const, text: l.response },
        ])
      : [
          {
            role: "bot" as const,
            text: `Hi! 👋 I'm your AI Tutor.${currentLesson ? ` You're on “${currentLesson.title}”.` : ""} What would you like help with?`,
          },
        ];
  const chatHistory = Array.from(new Set(logs.map((l) => l.prompt))).slice(0, 6);

  return {
    seedMessages,
    chatHistory,
    currentLessonId: currentLesson?.id ?? null,
    currentLessonTitle: currentLesson?.title ?? null,
  };
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export async function getProjectsForUser(userId: string, userTrack: string | null) {
  const projects = await prisma.project.findMany({
    where: { track: trackFilter(userTrack) },
    include: {
      module: { include: { phase: true } },
      submissions: { where: { userId }, orderBy: { createdAt: "desc" }, take: 1 },
    },
    orderBy: { title: "asc" },
  });
  return projects;
}

// Staff view: every project brief across all tracks, with program context and
// how many submissions each has received.
export async function getProjectsCatalog() {
  return prisma.project.findMany({
    include: {
      module: { include: { phase: true } },
      _count: { select: { submissions: true } },
    },
    orderBy: { title: "asc" },
  });
}

// ---------------------------------------------------------------------------
// Earn hub (real: payouts from ledger + open opportunities + my interests)
// ---------------------------------------------------------------------------

export async function getEarnData(userId: string) {
  const [payouts, opportunities, interests] = await Promise.all([
    prisma.ledgerEntry.findMany({
      where: { userId, kind: "payout" },
      orderBy: { occurredAt: "desc" },
    }),
    prisma.opportunity.findMany({
      where: { status: "open" },
      include: { partner: true, interests: { where: { userId } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.opportunityInterest.findMany({
      where: { userId },
      include: { opportunity: true },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const total = payouts.reduce((s, p) => s + p.amount, 0);
  return { payouts, opportunities, interests, total, totalLabel: formatFcfa(total) };
}

// ---------------------------------------------------------------------------
// Badges & certificates
// ---------------------------------------------------------------------------

export async function getBadgesData(userId: string) {
  const [allBadges, earned, certificates] = await Promise.all([
    prisma.badge.findMany({ include: { phase: true }, orderBy: { name: "asc" } }),
    prisma.userBadge.findMany({ where: { userId }, include: { badge: { include: { phase: true } } } }),
    prisma.certificate.findMany({ where: { userId }, include: { phase: true }, orderBy: { issuedAt: "asc" } }),
  ]);
  const earnedIds = new Set(earned.map((e) => e.badgeId));
  return {
    earned: earned.sort((a, b) => (a.badge.phase?.orderIndex ?? 99) - (b.badge.phase?.orderIndex ?? 99)),
    locked: allBadges
      .filter((b) => !earnedIds.has(b.id))
      .sort((a, b) => (a.phase?.orderIndex ?? 99) - (b.phase?.orderIndex ?? 99)),
    certificates,
  };
}

// Staff view: every badge/certificate ever issued, with who earned it — the
// admin overview's "Badges awarded"/"Certificates" cards link here so those
// counts are actually explorable, not just numbers.
export async function getBadgesAdmin() {
  const [userBadges, certificates] = await Promise.all([
    prisma.userBadge.findMany({
      include: {
        badge: { include: { phase: true } },
        user: { select: { id: true, name: true, email: true, track: true, initials: true, avatarBg: true } },
      },
      orderBy: { earnedAt: "desc" },
    }),
    prisma.certificate.findMany({
      include: {
        phase: true,
        user: { select: { id: true, name: true, email: true, track: true, initials: true, avatarBg: true } },
      },
      orderBy: { issuedAt: "desc" },
    }),
  ]);
  return { userBadges, certificates };
}

// Public: a single earned badge for its shareable page + social card image.
export async function getSharedBadge(id: string) {
  return prisma.userBadge.findUnique({
    where: { id },
    include: {
      badge: { include: { phase: true } },
      user: { select: { name: true, track: true } },
    },
  });
}

export async function getCertificateByCode(code: string) {
  return prisma.certificate.findUnique({
    where: { code },
    include: { user: true, phase: true },
  });
}

// ---------------------------------------------------------------------------
// Community, events, opportunities (shared)
// ---------------------------------------------------------------------------

export async function getCommunityFeed() {
  return prisma.post.findMany({
    include: { author: { select: { id: true, name: true, initials: true, avatarBg: true, role: true, title: true } } },
    orderBy: [{ pinned: "desc" }, { createdAt: "desc" }],
    take: 60,
  });
}

export async function getEventsForRole(role: string) {
  const audiences =
    role === "admin" || role === "manager"
      ? undefined // staff see everything
      : role === "student"
        ? ["all", "students"]
        : role === "partner"
          ? ["all", "partners"]
          : ["all", "applicants"];
  const where = audiences ? { audience: { in: audiences } } : {};
  const now = new Date();
  const [upcoming, past] = await Promise.all([
    prisma.event.findMany({ where: { ...where, startsAt: { gte: now } }, orderBy: { startsAt: "asc" }, take: 40 }),
    prisma.event.findMany({ where: { ...where, startsAt: { lt: now } }, orderBy: { startsAt: "desc" }, take: 15 }),
  ]);
  return { upcoming, past };
}

export async function getOpportunitiesData(userId: string, role: string) {
  const opportunities = await prisma.opportunity.findMany({
    include: {
      partner: true,
      postedBy: { select: { name: true, role: true } },
      interests: role === "student" ? { where: { userId } } : { include: { user: { select: { id: true, name: true, initials: true, avatarBg: true } } } },
      _count: { select: { interests: true } },
    },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
  return opportunities;
}

// ---------------------------------------------------------------------------
// Applicant workspace
// ---------------------------------------------------------------------------

// Cohort a new/accepted applicant should land in: prefer whichever cohort is
// currently open for applications, else fall back to the most recently
// started cohort. Used instead of blindly picking the oldest cohort, which
// would misassign applicants once a program has run more than one cohort.
export async function getAssignableCohort() {
  const open = await prisma.cohort.findFirst({
    where: { applicationsOpen: true },
    orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
  });
  if (open) return open;
  return prisma.cohort.findFirst({ orderBy: [{ startDate: "desc" }, { createdAt: "desc" }] });
}

// Public-safe: whichever cohort is currently open for applications (landing
// page banner + /apply). Returns null when nothing is open right now.
// Treats an unreachable or unconfigured database as "nothing open" so the
// public pages still render (and prerender at build time) without one.
export async function getOpenCohortForApply() {
  if (!process.env.DATABASE_URL) return null;
  try {
    return await prisma.cohort.findFirst({
      where: { applicationsOpen: true },
      orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
      select: { id: true, name: true },
    });
  } catch (error) {
    console.error("[queries] getOpenCohortForApply failed:", error);
    return null;
  }
}

export async function getWelcomeData(email: string) {
  const [application, events, cohort] = await Promise.all([
    prisma.application.findUnique({ where: { email: email.toLowerCase() } }),
    prisma.event.findMany({
      where: { startsAt: { gte: new Date() }, audience: { in: ["all", "applicants"] } },
      orderBy: { startsAt: "asc" },
      take: 5,
    }),
    getAssignableCohort(),
  ]);
  return { application, events, cohort };
}

// ---------------------------------------------------------------------------
// Staff: admin overview, reviews, applications, students, curriculum, ledger
// ---------------------------------------------------------------------------

export async function getAdminOverview() {
  const now = new Date();
  const [students, applicants, pendingApps, pendingVis, pendingSubs, cohorts, partners, events, avg, ledger] =
    await Promise.all([
      prisma.user.count({ where: { role: "student" } }),
      prisma.user.count({ where: { role: "applicant" } }),
      prisma.application.count({ where: { status: { in: ["new", "reviewing"] } } }),
      prisma.visibilitySubmission.count({ where: { status: "pending" } }),
      prisma.submission.count({ where: { status: { in: ["submitted", "ai_reviewed"] } } }),
      prisma.cohort.findMany({ include: { _count: { select: { users: true } } }, orderBy: { createdAt: "asc" } }),
      prisma.partner.count(),
      prisma.event.findMany({ where: { startsAt: { gte: now } }, orderBy: { startsAt: "asc" }, take: 5 }),
      prisma.user.aggregate({ where: { role: "student" }, _avg: { progressPercentage: true } }),
      prisma.ledgerEntry.groupBy({ by: ["kind"], _sum: { amount: true } }),
    ]);

  const ledgerByKind = Object.fromEntries(ledger.map((l) => [l.kind, l._sum.amount ?? 0]));
  const badgesAwarded = await prisma.userBadge.count();
  const certsIssued = await prisma.certificate.count();
  const [pendingImpactProjects, pendingImpactOutcomes] = await Promise.all([
    prisma.studentProject.count({ where: { status: { in: ["submitted", "under_review"] } } }),
    prisma.achievement.count({ where: { status: { in: ["submitted", "under_review"] } } }),
  ]);

  return {
    kpis: {
      students,
      applicants,
      pendingApps,
      pendingReviews: pendingVis + pendingSubs,
      pendingImpact: pendingImpactProjects + pendingImpactOutcomes,
      avgProgress: Math.round(avg._avg.progressPercentage ?? 0),
      partners,
      badgesAwarded,
      certsIssued,
      income: (ledgerByKind["sponsorship"] ?? 0) + (ledgerByKind["revenue"] ?? 0),
      paidOut: ledgerByKind["payout"] ?? 0,
    },
    cohorts,
    upcomingEvents: events,
  };
}

export async function getReviewQueues() {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  const [visibility, submissions, activeReviewers, respondedVis, respondedSubs] =
    await Promise.all([
      prisma.visibilitySubmission.findMany({
        where: { status: "pending" },
        include: { user: { select: { id: true, name: true, email: true, track: true, initials: true, avatarBg: true } } },
        orderBy: { submittedAt: "asc" },
      }),
      prisma.submission.findMany({
        where: { status: { in: ["submitted", "ai_reviewed"] } },
        include: {
          user: { select: { id: true, name: true, email: true, track: true, initials: true, avatarBg: true } },
          // module → phase gives reviewers the brief's program context
          project: { include: { module: { include: { phase: true } } } },
        },
        orderBy: { createdAt: "asc" },
      }),
      prisma.user.count({ where: { role: { in: ["admin", "manager"] } } }),
      // "Avg review time" = time to first response: from submission to the
      // reviewer's first decision (approve OR request changes). Both count, so
      // a prompt "request changes" registers as a fast review. "Approved this
      // month" is derived from the same rows but counts approvals only.
      prisma.visibilitySubmission.findMany({
        where: { status: { not: "pending" }, reviewedAt: { gte: monthStart } },
        select: { status: true, submittedAt: true, reviewedAt: true },
      }),
      prisma.submission.findMany({
        where: { status: { in: ["approved", "changes_requested", "mentor_reviewed"] }, updatedAt: { gte: monthStart } },
        select: { status: true, createdAt: true, updatedAt: true },
      }),
    ]);

  // Recently-decided visibility submissions, so a mistaken approval / requested-
  // changes can be undone (once decided they drop out of the pending queue).
  const recentlyDecidedVisibility = await prisma.visibilitySubmission.findMany({
    where: { status: { not: "pending" } },
    include: { user: { select: { id: true, name: true, email: true, track: true, initials: true, avatarBg: true } } },
    orderBy: { reviewedAt: "desc" },
    take: 8,
  });

  // Recently-decided project submissions, so a mistaken approval / requested-
  // changes can be undone (once decided they drop out of the pending queue).
  const recentlyDecidedSubmissions = await prisma.submission.findMany({
    where: { status: { in: ["approved", "changes_requested"] } },
    include: {
      user: { select: { id: true, name: true, email: true, track: true, initials: true, avatarBg: true } },
      project: true,
    },
    orderBy: { updatedAt: "desc" },
    take: 8,
  });

  // Time to first response: submission → the reviewer's first decision, across
  // both queues. A prompt "request changes" counts as a fast review.
  const reviewDurations = [
    ...respondedVis
      .filter((v) => v.reviewedAt !== null)
      .map((v) => v.reviewedAt!.getTime() - v.submittedAt.getTime()),
    ...respondedSubs.map((s) => s.updatedAt.getTime() - s.createdAt.getTime()),
  ];
  const avgReviewDays = reviewDurations.length
    ? Math.round((reviewDurations.reduce((a, b) => a + b, 0) / reviewDurations.length / 86_400_000) * 10) / 10
    : null;

  return {
    visibility,
    submissions,
    recentlyDecidedVisibility,
    recentlyDecidedSubmissions,
    stats: {
      pendingVisibility: visibility.length,
      pendingProjects: submissions.length,
      approvedThisMonth:
        respondedVis.filter((v) => v.status === "approved").length +
        respondedSubs.filter((s) => s.status === "approved").length,
      avgReviewDays,
      activeReviewers,
    },
  };
}

export async function getApplicationsAdmin() {
  return prisma.application.findMany({
    include: { reviewedBy: { select: { name: true } } },
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
  });
}

export async function getStudentsAdmin() {
  const [users, cohorts] = await Promise.all([
    prisma.user.findMany({
      // Select only what the Members list renders. `include` here pulled every
      // user column — including the encrypted AI keys, tutor session, bio and
      // password hash — for every account on each load; wasteful egress (and no
      // reason to move secrets around).
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        track: true,
        title: true,
        initials: true,
        avatarBg: true,
        cohortId: true,
        progressPercentage: true,
        suspendedAt: true,
        gender: true,
        cohort: { select: { name: true } },
        partner: { select: { name: true } },
        _count: { select: { userBadges: true } },
      },
      orderBy: [{ role: "asc" }, { createdAt: "desc" }],
    }),
    prisma.cohort.findMany({ orderBy: { createdAt: "asc" } }),
  ]);
  return { users, cohorts };
}

// ---------------------------------------------------------------------------
// Student progress insights (admin + manager): who's behind schedule in the
// current phase, and who's gone quiet — so staff can follow up proactively.
// ---------------------------------------------------------------------------

export type StudentInsight = {
  userId: string;
  status: "on_track" | "behind" | "inactive";
  phasePct: number; // % of current-phase lessons completed
  expectedPct: number; // % of current-phase time elapsed
  daysSinceActivity: number | null;
  currentPhaseName: string | null;
};

export async function getStudentProgressInsights(): Promise<{
  currentPhaseName: string | null;
  insights: StudentInsight[];
}> {
  const now = new Date();

  const phases = await prisma.phase.findMany({
    orderBy: { orderIndex: "asc" },
    include: { modules: { include: { lessons: { select: { id: true } } } } },
  });
  // The active phase: the latest one that has already started. Falls back to
  // the first phase if the program hasn't officially started yet.
  const currentPhase = [...phases].reverse().find((p) => p.startsAt && p.startsAt <= now) ?? phases[0] ?? null;

  let phaseElapsedPct = 0;
  const lessonIdsByTrack: Record<string, Set<string>> = { ALL: new Set(), A: new Set(), B: new Set() };
  if (currentPhase) {
    if (currentPhase.startsAt && currentPhase.endsAt) {
      const span = currentPhase.endsAt.getTime() - currentPhase.startsAt.getTime();
      const elapsed = now.getTime() - currentPhase.startsAt.getTime();
      phaseElapsedPct = span > 0 ? Math.min(1, Math.max(0, elapsed / span)) : 1;
    }
    for (const m of currentPhase.modules) {
      if (!lessonIdsByTrack[m.track]) lessonIdsByTrack[m.track] = new Set();
      for (const l of m.lessons) lessonIdsByTrack[m.track].add(l.id);
    }
  }

  const [students, lessonProgress, tutorActivity] = await Promise.all([
    prisma.user.findMany({ where: { role: "student" }, select: { id: true, track: true, progressPercentage: true } }),
    prisma.lessonProgress.findMany({ select: { userId: true, lessonId: true, completedAt: true } }),
    prisma.aiTutorLog.groupBy({ by: ["userId"], _max: { createdAt: true } }),
  ]);

  const lastActivity = new Map<string, Date>();
  const bump = (userId: string, at: Date) => {
    const prev = lastActivity.get(userId);
    if (!prev || at > prev) lastActivity.set(userId, at);
  };
  const doneLessonsByUser = new Map<string, Set<string>>();
  for (const lp of lessonProgress) {
    bump(lp.userId, lp.completedAt);
    if (!doneLessonsByUser.has(lp.userId)) doneLessonsByUser.set(lp.userId, new Set());
    doneLessonsByUser.get(lp.userId)!.add(lp.lessonId);
  }
  for (const t of tutorActivity) {
    if (t._max.createdAt) bump(t.userId, t._max.createdAt);
  }

  const INACTIVE_DAYS = 7;
  const BEHIND_THRESHOLD = 0.2; // 20 percentage points behind the phase clock

  const insights: StudentInsight[] = students.map((u) => {
    const applicable = new Set<string>([
      ...lessonIdsByTrack.ALL,
      ...(u.track ? lessonIdsByTrack[u.track] ?? [] : []),
    ]);
    const done = doneLessonsByUser.get(u.id) ?? new Set();
    const doneInPhase = [...applicable].filter((id) => done.has(id)).length;
    const phasePct = applicable.size > 0 ? doneInPhase / applicable.size : 0;

    const last = lastActivity.get(u.id) ?? null;
    const daysSinceActivity = last ? Math.floor((now.getTime() - last.getTime()) / 86_400_000) : null;

    const isInactive = u.progressPercentage < 100 && (daysSinceActivity === null || daysSinceActivity >= INACTIVE_DAYS);
    const isBehind = Boolean(currentPhase?.endsAt) && phaseElapsedPct - phasePct > BEHIND_THRESHOLD;

    return {
      userId: u.id,
      status: isInactive ? "inactive" : isBehind ? "behind" : "on_track",
      phasePct: Math.round(phasePct * 100),
      expectedPct: Math.round(phaseElapsedPct * 100),
      daysSinceActivity,
      currentPhaseName: currentPhase?.name ?? null,
    };
  });

  return { currentPhaseName: currentPhase?.name ?? null, insights };
}

// ---------------------------------------------------------------------------
// Single-student detail (staff): full progress/submissions/badges/activity
// breakdown for one student, used by the Reviews/Members "view profile" link.
// ---------------------------------------------------------------------------

export async function getStudentDetail(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      cohort: true,
      partner: true,
      userBadges: { include: { badge: true }, orderBy: { earnedAt: "desc" } },
      certificates: { include: { phase: true }, orderBy: { issuedAt: "desc" } },
      visibilitySubmission: true,
      submissions: { include: { project: true }, orderBy: { createdAt: "desc" } },
      lessonProgress: { select: { lessonId: true, completedAt: true } },
    },
  });
  if (!user) return null;

  const [tutorCount, lastTutor, visibilityHistory, impactBaseline, impactProjects, impactOutcomes] = await Promise.all([
    prisma.aiTutorLog.count({ where: { userId } }),
    prisma.aiTutorLog.findFirst({ where: { userId }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    prisma.visibilityReview.findMany({
      where: { userId },
      include: { reviewer: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.impactBaseline.findUnique({ where: { userId } }),
    prisma.studentProject.findMany({
      where: { userId },
      include: { reviewer: { select: { name: true } } },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.achievement.findMany({
      where: { userId },
      include: { reviewer: { select: { name: true } } },
      orderBy: { updatedAt: "desc" },
    }),
  ]);

  const phases = await prisma.phase.findMany({
    orderBy: { orderIndex: "asc" },
    include: { modules: { where: { track: { in: ["ALL", user.track ?? "A"] } }, include: { lessons: { select: { id: true } } } } },
  });
  const doneLessonIds = new Set(user.lessonProgress.map((lp) => lp.lessonId));
  const phaseBreakdown = phases.map((phase) => {
    const lessons = phase.modules.flatMap((m) => m.lessons);
    const done = lessons.filter((l) => doneLessonIds.has(l.id)).length;
    return {
      id: phase.id,
      name: phase.name,
      total: lessons.length,
      done,
      pct: lessons.length ? Math.round((done / lessons.length) * 100) : 0,
    };
  });

  const lastLessonAt = user.lessonProgress.reduce<Date | null>(
    (max, lp) => (!max || lp.completedAt > max ? lp.completedAt : max),
    null,
  );

  return {
    user,
    phaseBreakdown,
    tutorCount,
    lastTutorAt: lastTutor?.createdAt ?? null,
    lastLessonAt,
    visibilityHistory,
    impactBaseline,
    impactProjects,
    impactOutcomes,
  };
}

// A student's own visibility review history (for their profile page).
export async function getVisibilityHistory(userId: string) {
  return prisma.visibilityReview.findMany({
    where: { userId },
    include: { reviewer: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
}

// All of a student's submissions for one project, newest first — the full
// submission history + reviews shown on the project detail page.
export async function getProjectSubmissionHistory(userId: string, projectId: string) {
  return prisma.submission.findMany({
    where: { userId, projectId },
    orderBy: { createdAt: "desc" },
  });
}

export async function getCurriculumAdmin() {
  return prisma.phase.findMany({
    orderBy: { orderIndex: "asc" },
    include: {
      badge: true,
      modules: {
        orderBy: { orderIndex: "asc" },
        include: { lessons: { orderBy: { orderIndex: "asc" } }, projects: true },
      },
    },
  });
}

export async function getCohortsAdmin() {
  return prisma.cohort.findMany({
    include: { _count: { select: { users: true } } },
    orderBy: { createdAt: "asc" },
  });
}

export async function getPartnersAdmin() {
  return prisma.partner.findMany({
    include: { users: true, _count: { select: { opportunities: true, pipelineCards: true } } },
    orderBy: { createdAt: "asc" },
  });
}

export async function getLedgerData() {
  const [entries, partners, students] = await Promise.all([
    prisma.ledgerEntry.findMany({
      include: { partner: true, user: { select: { name: true } }, createdBy: { select: { name: true } } },
      orderBy: { occurredAt: "desc" },
    }),
    prisma.partner.findMany({ orderBy: { name: "asc" } }),
    prisma.user.findMany({ where: { role: "student" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const sum = (kind: string) => entries.filter((e) => e.kind === kind).reduce((s, e) => s + e.amount, 0);
  return {
    entries,
    partners,
    students,
    totals: {
      sponsorship: sum("sponsorship"),
      revenue: sum("revenue"),
      payout: sum("payout"),
      expense: sum("expense"),
      net: sum("sponsorship") + sum("revenue") - sum("payout") - sum("expense"),
    },
  };
}

// ---------------------------------------------------------------------------
// Partner suite
// ---------------------------------------------------------------------------

export async function getTalentPool() {
  const users = await prisma.user.findMany({
    where: { role: "student", talentVisible: true },
    include: { _count: { select: { userBadges: true, submissions: true } }, cohort: true },
    orderBy: { progressPercentage: "desc" },
  });
  return users;
}

export async function getPipelineForPartner(partnerId: string) {
  const cards = await prisma.pipelineCard.findMany({
    where: { partnerId },
    include: { user: { select: { id: true, name: true, initials: true, avatarBg: true, track: true, title: true, progressPercentage: true } } },
    orderBy: { createdAt: "asc" },
  });
  return cards;
}

export async function getImpactData() {
  const [students, visApproved, badges, certs, avg, hired, payoutAgg] = await Promise.all([
    prisma.user.count({ where: { role: "student" } }),
    prisma.visibilitySubmission.count({ where: { status: "approved" } }),
    prisma.userBadge.count(),
    prisma.certificate.count(),
    prisma.user.aggregate({ where: { role: "student" }, _avg: { progressPercentage: true } }),
    prisma.pipelineCard.count({ where: { stage: "Hired" } }),
    prisma.ledgerEntry.aggregate({ where: { kind: "payout" }, _sum: { amount: true } }),
  ]);
  return {
    students,
    visApproved,
    badges,
    certs,
    avgProgress: Math.round(avg._avg.progressPercentage ?? 0),
    hired,
    paidToStudents: payoutAgg._sum.amount ?? 0,
  };
}

export async function getPartnerOverview(partnerId: string | null) {
  const [org, impact] = await Promise.all([
    partnerId
      ? prisma.partner.findUnique({
          where: { id: partnerId },
          include: {
            opportunities: { include: { _count: { select: { interests: true } } }, orderBy: { createdAt: "desc" } },
            pipelineCards: { include: { user: { select: { name: true, initials: true, avatarBg: true } } } },
            ledgerEntries: { orderBy: { occurredAt: "desc" }, take: 5 },
          },
        })
      : Promise.resolve(null),
    getImpactData(),
  ]);
  const talentCount = await prisma.user.count({ where: { role: "student", talentVisible: true } });
  return { org, impact, talentCount };
}

// ---------------------------------------------------------------------------
// Student Impact & Outcomes
// ---------------------------------------------------------------------------

const THIRTY_DAYS_MS = 30 * 86_400_000;

/** Student view: own impact profile — items, auto-pulled signals, completion. */
export async function getMyImpact(userId: string) {
  const [user, baseline, projects, outcomes, approvedCapstones, payouts, wonInterests, cohortMates] =
    await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true, name: true, githubUrl: true, linkedinUrl: true, portfolioUrl: true,
          lastOutcomeCheckInAt: true, cohortId: true,
          visibilitySubmission: { select: { status: true } },
          cohort: { select: { status: true } },
        },
      }),
      prisma.impactBaseline.findUnique({ where: { userId } }),
      prisma.studentProject.findMany({ where: { userId }, orderBy: { updatedAt: "desc" } }),
      prisma.achievement.findMany({ where: { userId }, orderBy: { updatedAt: "desc" } }),
      prisma.submission.findMany({
        where: { userId, status: "approved" },
        include: { project: { select: { title: true } } },
        orderBy: { updatedAt: "desc" },
      }),
      prisma.ledgerEntry.findMany({ where: { userId, kind: "payout" }, orderBy: { occurredAt: "desc" } }),
      prisma.opportunityInterest.findMany({
        where: { userId, status: { in: ["accepted", "hired"] } },
        include: { opportunity: { select: { title: true } } },
      }),
      prisma.user.findMany({
        where: { role: "student", id: { not: userId } },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
    ]);
  if (!user) throw new Error("User not found");

  const lastActivity = Math.max(
    0,
    ...projects.map((p) => p.updatedAt.getTime()),
    ...outcomes.map((a) => a.updatedAt.getTime()),
    user.lastOutcomeCheckInAt?.getTime() ?? 0,
  );
  // Profile completeness — 5 checks; outcomes deliberately excluded so nobody
  // feels pressured to invent wins to reach 100%.
  const checks = {
    profiles: Boolean(user.githubUrl && user.linkedinUrl),
    baseline: Boolean(baseline?.studentCompletedAt),
    project: projects.length > 0,
    evidence: projects.some((p) => Array.isArray(p.evidenceLinks) && (p.evidenceLinks as unknown[]).length > 0),
    fresh: lastActivity > Date.now() - THIRTY_DAYS_MS,
  };
  const completionPct = Math.round((100 * Object.values(checks).filter(Boolean).length) / 5);

  // Outcome status board (separate from completeness — states, not scores).
  const has = (pred: (a: (typeof outcomes)[number]) => boolean) => outcomes.some(pred);
  const outcomeBoard = {
    validation: projects.some((p) => p.externalTested && p.testerKind),
    client: has((a) => a.kind === "client"),
    employment: has((a) => a.kind === "job"),
    internship: has((a) => a.kind === "internship"),
    income: has((a) => ["freelance", "client", "earning", "business"].includes(a.kind) && (a.amount ?? 0) > 0) || payouts.length > 0,
    business: has((a) => a.kind === "business"),
  };

  return { user, baseline, projects, outcomes, approvedCapstones, payouts, wonInterests, cohortMates, checks, completionPct, outcomeBoard };
}

/** Staff verification queue: pending impact items across both types. */
export async function getImpactQueue() {
  const userSelect = { select: { id: true, name: true, email: true, track: true, initials: true, avatarBg: true } };
  const [pendingProjects, pendingOutcomes, decidedProjects, decidedOutcomes] = await Promise.all([
    prisma.studentProject.findMany({
      where: { status: { in: ["submitted", "under_review"] } },
      include: { user: userSelect },
      orderBy: { createdAt: "asc" },
    }),
    prisma.achievement.findMany({
      where: { status: { in: ["submitted", "under_review"] } },
      include: { user: userSelect },
      orderBy: { createdAt: "asc" },
    }),
    prisma.studentProject.findMany({
      where: { status: { in: ["verified", "changes_requested", "rejected"] } },
      include: { user: userSelect, reviewer: { select: { name: true } } },
      orderBy: { reviewedAt: "desc" },
      take: 8,
    }),
    prisma.achievement.findMany({
      where: { status: { in: ["verified", "changes_requested", "rejected"] } },
      include: { user: userSelect, reviewer: { select: { name: true } } },
      orderBy: { reviewedAt: "desc" },
      take: 8,
    }),
  ]);
  return { pendingProjects, pendingOutcomes, decidedProjects, decidedOutcomes };
}

/**
 * Staff impact dashboard: the conversion funnel (distinct students per stage),
 * the inclusion & access panel (consented baseline aggregates only) and
 * verified-first outcome tiles. Funnel rules are deliberately strict:
 * externally tested requires externalTested AND testerKind; "used by real
 * users" requires maturity used_by_real_users|paid — orgName is context, not
 * proof of adoption.
 */
export async function getImpactDashboard() {
  const [students, baselines, projects, outcomes, badgeHolders, payoutAgg] = await Promise.all([
    prisma.user.findMany({ where: { role: "student" }, select: { id: true, gender: true } }),
    prisma.impactBaseline.findMany(),
    prisma.studentProject.findMany({
      select: {
        id: true, userId: true, title: true, status: true, projectContext: true, maturity: true,
        externalTested: true, testerKind: true, orgName: true, evidenceLinks: true,
      },
    }),
    prisma.achievement.findMany({
      select: { id: true, userId: true, title: true, kind: true, status: true, amount: true, evidenceLinks: true, techascendContribution: true },
    }),
    prisma.userBadge.findMany({ select: { userId: true }, distinct: ["userId"] }),
    prisma.ledgerEntry.aggregate({ where: { kind: "payout" }, _sum: { amount: true } }),
  ]);

  const studentIds = new Set(students.map((s) => s.id));
  const distinct = (ids: string[]) => new Set(ids.filter((id) => studentIds.has(id))).size;
  const realWorld = projects.filter((p) => REAL_WORLD_CONTEXTS.includes(p.projectContext));
  const tested = projects.filter((p) => p.externalTested && p.testerKind);
  const usedByReal = projects.filter((p) => p.maturity === "used_by_real_users" || p.maturity === "paid");
  const moneyOutcomes = outcomes.filter((a) => ["freelance", "client", "earning", "business"].includes(a.kind));
  const paidStudents = new Set([
    ...projects.filter((p) => p.maturity === "paid").map((p) => p.userId),
    ...moneyOutcomes.map((a) => a.userId),
  ]);
  const economicVerified = outcomes.filter(
    (a) => a.status === "verified" && ["job", "internship", "freelance", "client", "business"].includes(a.kind),
  );

  const funnel = [
    { key: "participants", label: "Participants", students: students.length },
    { key: "milestones", label: "Completed capability milestones", students: distinct(badgeHolders.map((b) => b.userId)) },
    { key: "projects", label: "Built projects", students: distinct(projects.map((p) => p.userId)) },
    { key: "realworld", label: "Built real-world solutions", students: distinct(realWorld.map((p) => p.userId)) },
    { key: "tested", label: "Externally tested", students: distinct(tested.map((p) => p.userId)) },
    { key: "used", label: "Used by real users", students: distinct(usedByReal.map((p) => p.userId)) },
    { key: "paid", label: "Paid opportunities", students: distinct([...paidStudents]) },
    { key: "economic", label: "Employment / Freelance / Business (verified)", students: distinct(economicVerified.map((a) => a.userId)) },
  ];

  // Inclusion & access — consented aggregates only; barrier text NEVER leaves
  // the student-detail page.
  const consented = baselines.filter((b) => b.consentToAggregatedImpactReporting);
  const inclusion = {
    participants: students.length,
    baselinesCompleted: baselines.filter((b) => b.studentCompletedAt).length,
    consented: consented.length,
    barriersDeclared: consented.filter((b) => b.opportunityBarrierDeclared === "yes").length,
    firstStructuredTraining: consented.filter((b) => !b.previousTechTraining).length,
    noPriorTechEmployment: consented.filter((b) => !b.techEmploymentAtEntry).length,
    women: students.filter((s) => s.gender === "female").length,
    men: students.filter((s) => s.gender === "male").length,
    genderNotSet: students.filter((s) => !s.gender || s.gender === "prefer_not_to_say").length,
  };

  const tierOf = (links: unknown, status: string) =>
    status === "verified" ? "verified" : Array.isArray(links) && links.length > 0 ? "evidenced" : "self_reported";
  const countTiers = <T extends { evidenceLinks: unknown; status: string }>(rows: T[]) => ({
    total: rows.length,
    verified: rows.filter((r) => r.status === "verified").length,
    evidenced: rows.filter((r) => tierOf(r.evidenceLinks, r.status) === "evidenced").length,
    selfReported: rows.filter((r) => tierOf(r.evidenceLinks, r.status) === "self_reported").length,
  });

  const orgNames = new Set(
    tested.filter((p) => p.orgName).map((p) => (p.orgName as string).trim().toLowerCase()),
  );
  const verifiedEarnings = moneyOutcomes
    .filter((a) => a.status === "verified")
    .reduce((s, a) => s + (a.amount ?? 0), 0);

  const tiles = {
    projects: countTiers(projects),
    realWorldProjects: countTiers(realWorld),
    outcomes: countTiers(outcomes),
    jobs: countTiers(outcomes.filter((a) => a.kind === "job")),
    internships: countTiers(outcomes.filter((a) => a.kind === "internship")),
    orgsEngaged: orgNames.size,
    verifiedEarnings,
    verifiedEarningsLabel: formatFcfa(verifiedEarnings),
    ledgerPayouts: payoutAgg._sum.amount ?? 0,
    ledgerPayoutsLabel: formatFcfa(payoutAgg._sum.amount ?? 0),
  };

  return { funnel, inclusion, tiles };
}
