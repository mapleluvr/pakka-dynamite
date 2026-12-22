import test from "node:test";
import assert from "node:assert/strict";
import * as primary from "../src/webui/primary.ts";

const refused = { status: "local-refusal", reason: "capacity", reserved: true };
const reply = { status: "response", reason: null };
const work = {
  workId: "original", revision: "1", unresolved: false,
  inputs: [{ entryId: "39", receiptId: "r1" }, { entryId: "50", receiptId: "r2" }],
  attempts: [reply, refused], continuations: [],
  toolGroups: [{ entryId: "40", resultEntryIds: ["44"], complete: true }],
  eligibility: { status: "continue", reason: "local-refusal" },
};

test("a final local refusal cannot erase an earlier uncertain attempt or turn a reservation into delivery", () => {
  const previous = { status: "possible-send" };
  assert.match(primary.nextStep(work, true).label, /未发送/);
  assert.equal(primary.nextStep(work, true).action, "continue");
  for (const status of ["unknown", "possible-send", "preparing"]) {
    const result = primary.nextStep({ ...work, attempts: [{ status }, refused] }, true);
    assert.equal(result.action, null);
    assert.match(result.label, /待核对|尚未确认/);
  }
  assert.equal(primary.nextStep({ ...work, unresolved: true }, true).action, null);
  assert.equal(primary.nextStep({ ...work, attempts: [previous, reply] }, true).action, null);
  assert.equal(primary.nextStep({ ...work, attempts: [reply],
    eligibility: { status: "denied", reason: "settled" } }, true).action, null);
});

test("only explicit current eligibility can offer Cut, never a pending continuation, incomplete group or old refusal", () => {
  const cut = { ...work, eligibility: { status: "cut", reason: "input-limit" },
    attempts: [{ status: "provider-refusal", reason: "input-limit" }] };
  assert.equal(primary.nextStep(cut, true).action, "cut");
  assert.equal(primary.nextStep(cut, false).action, null);
  assert.equal(primary.nextStep({ ...cut, toolGroups: [{ complete: false }] }, true).action, null);
  for (const status of ["unknown", "placed"])
    assert.equal(primary.nextStep({ ...cut, continuations: [{ status }] }, true).action, null);
  for (const reason of ["queue", "active", "stale", "unavailable", "incomplete"])
    assert.equal(primary.nextStep({ ...work, eligibility: { status: "denied", reason } }, true).action, null);
});

test("the current reason describes the projection, not an inferred hard limit or a past refusal", () => {
  assert.match(primary.describe({ ...refused, projectionReason: "dynamite:capacity-exceeded" }), /保留.*仍超/);
  assert.match(primary.describe({ ...refused, projectionReason: "dynamite:capacity-uncertain" }), /无法确认.*超限/);
  assert.doesNotMatch(primary.describe({ ...refused, projectionReason: "unrecognized" }), /仍超|unrecognized/);
  assert.doesNotMatch(primary.describe({ ...reply, projectionReason: "dynamite:capacity-exceeded" }), /超限/);
  assert.match(primary.nextStep({ ...work, attempts: [reply], eligibility: { status: "denied", reason: "stale" } }, true).hint, /已变化/);
  assert.match(primary.nextStep({ ...work, attempts: [reply], eligibility: { status: "denied", reason: "settled" } }, true).label, /收到匹配响应/);
  assert.match(primary.nextStep({ ...work, attempts: [refused, { status: "possible-send" }, refused] }, true).label, /可能已发送/);
});

test("a retry links to its own attempt, and a previous Cut is independent of this request", () => {
  const first = { attemptId: "a", requestId: "r", status: "provider-refusal", reason: "joint-limit", outputTokens: 16384 };
  const retry = { ...reply, attemptId: "b", requestId: "r", retryOf: "a", outputTokens: 4096 };
  assert.match(primary.retrySummary([first, retry]), /16,384.*4,096/);
  assert.equal(primary.retrySummary([{ ...first, attemptId: "other" }, retry]), null);
  assert.equal(primary.retrySummary([first, { ...retry, outputTokens: null }]), null);
  const cut = { requestId: "r", adoptionId: "saved" };
  assert.equal(primary.adoptedCut({ ...retry, adoptionId: "saved" }, cut), true);
  assert.equal(primary.adoptedCut(retry, cut), false);
  assert.equal(primary.adoptedCut({ ...retry, adoptionId: "other" }, cut), false);
  assert.equal(primary.adoptedCut({ ...retry, adoptionId: "saved" }, { ...cut, requestId: "other" }), false);
});

test("the pinned work and continuation must match; another correction may belong to the same work", () => {
  const submitted = { ...work, continuations: [{ continuationId: "k", status: "placed", cut: true }] };
  const query = { workId: "original", continuationId: "k" };
  assert.equal(primary.matches(submitted, query), true);
  assert.equal(primary.matches(submitted, { ...query, workId: "sibling" }), false);
  assert.equal(primary.matches(submitted, { ...query, continuationId: "z" }), false);
  assert.equal(primary.matches(work, query), false);
  assert.equal(primary.matches(work, { receiptId: "r2" }), true);
  assert.equal(primary.matches(work, { receiptId: "r3" }), false);
});

test("parallel continue: the winner's answer is not the loser's receipt; later work stays usable", () => {
  const lost = { workId: "original", continuationId: "mine" };
  const another = { workId: "other", continuationId: "next" };
  const winner = { ...work, continuations: [{ continuationId: "theirs", status: "done" }] };
  assert.deepEqual(primary.pendingFor([lost], winner), lost);
  assert.equal(primary.pendingFor([lost], { ...work, workId: "other" }), undefined);
  const unresolved = { ...winner, continuations: [{ continuationId: "mine", status: "unknown" }] };
  assert.deepEqual(primary.pendingFor([lost, another], unresolved), lost);
  const confirmed = { ...winner, continuations: [{ continuationId: "mine", status: "unanswered" }] };
  assert.equal(primary.pendingFor([lost, another], confirmed), undefined);
  assert.equal(primary.pendingFor([lost], { ...confirmed, workId: "other" }), undefined);
});

test("a missing receipt keeps its original ticket but a reviewed different revision may start a new request", () => {
  const ticket = { workId: work.workId, continuationId: "mine", revision: "1" };
  const current = { ...work, revision: "2" };
  assert.equal(primary.nextStep(work, true, [ticket], true).action, null);
  assert.equal(primary.nextStep(current, true, [ticket], false).action, null);
  assert.equal(primary.nextStep(current, true, [ticket], true).action, "continue");
  assert.equal(primary.nextStep(current, false, [ticket], true).action, null);
  assert.equal(primary.nextStep({ ...current, unresolved: true }, true, [ticket], true).action, null);
  assert.equal(primary.nextStep({ ...current, eligibility: { status: "cut", reason: "input-limit" } },
    true, [ticket], true).action, "cut");
  for (const status of ["unknown", "placed"]) {
    const registered = { ...current, continuations: [{ continuationId: "mine", status }] };
    assert.equal(primary.nextStep(registered, true, [ticket], true).action, null);
  }
  assert.equal(primary.pendingFor([ticket], current), ticket);
  const originalQuery = { workId: "original", continuationId: "mine" };
  assert.deepEqual(primary.ticketQuery(ticket), originalQuery);
  assert.equal(primary.nextStep(current, true, [originalQuery], true).action, null);
});

test("independent tickets: an earlier version can return and only a matching final record settles its own ticket", () => {
  const newer = { workId: "original", continuationId: "second", revision: "2" };
  const older = { workId: "original", continuationId: "first", revision: "1" };
  const other = { ...older, workId: "other" };
  const tickets = [newer, older, other];
  assert.equal(primary.nextStep(work, true, tickets, true).action, null);
  assert.equal(primary.pendingFor(tickets, work), older);
  assert.equal(primary.nextStep(work, true, [other]).action, "continue");
  const updated = { ...work, revision: "3", continuations: [
    { continuationId: "theirs", status: "done" }, { continuationId: "second", status: "done" },
  ] };
  assert.deepEqual(primary.unsettledTickets(tickets, updated), [older, other]);
  assert.equal(primary.nextStep(updated, true, tickets, true).action, "continue");
  const excerpt = { ...updated, continuations: [], omitted: { continuations: 2 } };
  assert.deepEqual(primary.unsettledTickets(tickets, excerpt), tickets);
});

test("a bounded work excerpt shows full counts; hidden unresolved attempts still block continuation", () => {
  const excerpt = {
    ...work, unresolved: true,
    omitted: { inputs: 2, toolGroups: 127, attempts: 202, continuations: 1 },
  };
  assert.deepEqual(primary.workCounts(excerpt), {
    inputs: 4, toolGroups: 128, attempts: 204, continuations: 1, excerpt: true,
  });
  assert.equal(primary.nextStep(excerpt, true).action, null);
  assert.match(primary.nextStep(excerpt, true).label, /待核对/);
  assert.deepEqual(primary.workCounts(work), {
    inputs: 2, toolGroups: 1, attempts: 2, continuations: 0, excerpt: false,
  });
  assert.equal(primary.workCounts({ ...work, omitted: {
    inputs: 0, toolGroups: 0, attempts: 0, continuations: 0,
  } }).excerpt, false);
});

test("only a matching source page can move the cursor, even on the same Conversation", () => {
  const request = { version: "a", tag: 3, offset: 2 };
  const page = { ...request, text: "📎文", nextOffset: 5 };
  assert.equal(primary.validPage(page, request), true);
  assert.equal(primary.validPage({ ...page, nextOffset: null }, request), true);
  for (const part of [{ offset: 0 }, { version: "b" }, { tag: 4 }, { nextOffset: 2 }, { nextOffset: 4 }, { nextOffset: 6 }])
    assert.equal(primary.validPage({ ...page, ...part }, request), false);
});
