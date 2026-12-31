import { useId, useState } from "react";
import type { ReactNode } from "react";
import { BackupPage, Dialog, Envelope, ErrorText, Frame, PAST_NOTE, RefreshButton, start, TagPicker, Tags, toggled, unwrap, useCall, useCopy, Welcome } from "../ui/common.tsx";
import type { Brand } from "../ui/common.tsx";
import { count, formatDate, formatPrice, formatTime, timeLeft } from "../ui/format.ts";
import { isValidDescription, isValidTitle, MAX_DESCRIPTION, MAX_TITLE, TAG_GROUPS } from "../protocol/validate.ts";
import { DAY, MAX_DAYS, RETENTION } from "../shared.ts";
import type { BuyerBridge } from "../shared.ts";
import type { BuyerState, Draft, MyRequest, ReceivedTender } from "./service.ts";

const bridge = window.tender as BuyerBridge;

const brand: Brand = {
  name: "Requestack Buyer",
  patternSize: [16, 16],
  pattern: (
    <>
      <path d="M0 0L16 16M16 0L0 16M8 0V16M0 8H16" stroke="#fff" strokeOpacity=".55" strokeWidth="1" fill="none" />
      <circle cx="8" cy="8" r="3" fill="var(--lining)" stroke="#fff" strokeWidth="1" />
      {[[0, 0], [16, 0], [0, 16], [16, 16]].map(([x, y]) => (
        <circle key={`${x} ${y}`} cx={x} cy={y} r="2" fill="#fff" />
      ))}
    </>
  ),
};

type View = { page: "new" } | { page: "backup" } | { page: "request"; id: string };

const EMPTY_DRAFT: Draft = { title: "", description: "", tags: [], days: 14 };
const unixNow = () => Math.floor(Date.now() / 1000);

function App({ state }: { state: BuyerState }) {
  const [view, setView] = useState<View | null>(null);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const { email, requests, past } = state;
  if (!email) {
    return (
      <Welcome
        bridge={bridge}
        brand={brand}
        title="Post a request without saying who you are"
        text="Sellers see your request, not your identity. A seller gets your email only after you choose their tender."
      />
    );
  }

  const now = unixNow();
  const choosing = requests.filter((r) => now >= r.expiresAt).sort((a, b) => a.expiresAt - b.expiresAt);
  const open = requests.filter((r) => now < r.expiresAt);
  const wanted = view?.page === "request" ? [...requests, ...past].find((r) => r.id === view.id) : undefined;
  // The start page, also when the open request is not there any more.
  const request = wanted ?? (!view || view.page === "request" ? (choosing[0] ?? open[0]) : undefined);
  const total = requests.length + past.length;
  const page = request ? "request" : view?.page === "backup" ? "backup" : "new";

  const menuProps = { current: request, onOpen: (id: string) => setView({ page: "request", id }) };
  const menu = (
    <>
      <button type="button" className="primary full" onClick={() => setView({ page: "new" })}>
        New request
      </button>
      <div className="my-requests-title">
        <h2>My requests</h2>
        <RefreshButton bridge={bridge} problem={state.problem} />
      </div>
      <div className="nav-list my-requests">
        <MenuSection title="Choosing" requests={choosing} lines={(r) => [summary(r), `Choose by ${formatDate(r.expiresAt + RETENTION)}`]} {...menuProps} />
        <MenuSection title="Open for tenders" requests={open} lines={(r) => [summary(r), openTime(r)]} {...menuProps} />
        <MenuSection title="Past" requests={past} lines={(r) => [pastSummary(r)]} limit={PAST_SHOWN} {...menuProps} />
        {!requests.length && !past.length && <p>{state.loaded ? "No requests yet" : state.problem ? "Not loaded" : "Loading"}</p>}
      </div>
    </>
  );
  return (
    <Frame
      bridge={bridge}
      brand={brand}
      email={email}
      problem={state.problem}
      menu={menu}
      backupOpen={page === "backup"}
      onBackup={() => setView({ page: "backup" })}
      signOutConsequences={
        <>
          <p>
            <strong>Without a backup file, you can’t get back {total ? `your ${count(total, "request")}` : "your requests"}</strong>, the tenders you received or
            the emails of the sellers you chose. Your open requests stay on the platform, but you can no longer read or choose their tenders.
          </p>
          <p>An older backup file doesn’t include what you published or chose after you exported it.</p>
        </>
      }
    >
      {request && (past.includes(request) ? <PastPage key={request.id} request={request} /> : <RequestPage key={request.id} request={request} email={email} />)}
      {page === "backup" && (
        <BackupPage
          bridge={bridge}
          contents={`The file holds your keys, your sign-in certificate, your ${total ? count(total, "request") : "requests"} and the tenders you chose, with the sellers’ emails. If you lose this computer, only this file can bring them back.`}
          reminder={
            <>
              <strong>Export again after you publish a request or choose a tender.</strong> Older backup files don’t include what you publish or choose later.
            </>
          }
        />
      )}
      {page === "new" && (
        <NewRequest
          draft={draft}
          onDraft={setDraft}
          onPublished={(id) => {
            setDraft(EMPTY_DRAFT);
            setView({ page: "request", id });
          }}
        />
      )}
    </Frame>
  );
}

// --- The list of requests ---

/** How many past requests the menu shows before the user asks for all. */
const PAST_SHOWN = 5;

function MenuSection({ title, requests, lines, limit = Infinity, current, onOpen }: {
  title: string;
  requests: MyRequest[];
  /** What an entry shows under its title. */
  lines(request: MyRequest): string[];
  limit?: number;
  current: MyRequest | undefined;
  onOpen(id: string): void;
}) {
  const id = useId();
  const [open, setOpen] = useState(true);
  const [all, setAll] = useState(false);
  if (!requests.length) return null;
  const shown = all ? requests : requests.slice(0, limit);
  return (
    <section>
      <h3>
        <button type="button" className="nav-section" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {title} ({requests.length})
          <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12">
            <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="2" />
          </svg>
        </button>
      </h3>
      <div id={id} hidden={!open}>
        {shown.map((r) => (
          <button key={r.id} type="button" className="nav-request" aria-current={r === current ? "page" : undefined} onClick={() => onOpen(r.id)}>
            <span className="nav-title">{r.title}</span>
            {lines(r).map((text) => (
              <span key={text}>{text}</span>
            ))}
          </button>
        ))}
        {shown.length < requests.length && (
          <button type="button" className="link" onClick={() => setAll(true)}>
            Show all {requests.length}
          </button>
        )}
      </div>
    </section>
  );
}

function summary({ tenders, expiresAt }: MyRequest): string {
  if (!tenders.length) return unixNow() < expiresAt ? "No tenders yet" : "No tenders";
  const chosen = tenders.filter((t) => t.chosen).length;
  return count(tenders.length, "tender") + (chosen ? `, ${chosen} chosen` : "");
}

function openTime(request: MyRequest): string {
  const left = timeLeft(request.expiresAt);
  return left === "Closes today" ? left : `${left} for tenders`;
}

const pastSummary = ({ tenders, expiresAt }: MyRequest): string => `${tenders.length || "None"} chosen, ended ${formatDate(expiresAt + RETENTION)}`;

// --- One request and its tenders ---

function RequestPage({ request, email }: { request: MyRequest; email: string }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [asking, setAsking] = useState(false);
  const { busy, error, run } = useCall();
  const { tenders } = request;
  const canChoose = unixNow() < request.expiresAt + RETENTION;
  const picked = canChoose ? tenders.filter((t) => !t.chosen && selected.includes(t.id)) : [];

  const award = () =>
    run(async () => {
      try {
        await unwrap(bridge.award(request.id, picked.map((t) => t.id)));
      } finally {
        setAsking(false);
        setSelected([]);
      }
    });

  return (
    <>
      <RequestHeader request={request}>
        <Timeline request={request} />
      </RequestHeader>
      <section className="tenders">
        <ErrorText code={error} />
        <h2 className="list-title">{summary(request)}</h2>
        {!tenders.length && unixNow() < request.expiresAt && <p className="empty">This app checks for new tenders every minute.</p>}
        {tenders.map((t) => (
          <Tender key={t.id} tender={t}>
            {t.chosen ? (
              <div className="chosen">
                <strong>Chosen</strong>
                <span>Your email was shared</span>
              </div>
            ) : (
              canChoose && (
                <label className="select">
                  <input type="checkbox" checked={selected.includes(t.id)} onChange={() => setSelected(toggled(selected, t.id))} />
                  Select
                </label>
              )
            )}
          </Tender>
        ))}
      </section>
      {picked.length > 0 && (
        <div className="choose-bar">
          <p>
            {picked.length} selected. Once you choose, {picked.length === 1 ? "this seller gets" : "these sellers get"} your email.
          </p>
          <button type="button" className="primary" onClick={() => setAsking(true)}>
            Choose {count(picked.length, "tender")}
          </button>
        </div>
      )}
      {asking && picked.length > 0 && (
        <Dialog className="dialog envelope-dialog" labelledBy="share" onClose={() => setAsking(false)}>
          <Envelope brand={brand} label="Email to share" email={email} />
          <div className="envelope-text">
            <h2 id="share">Share your email with {count(picked.length, "seller")}?</h2>
            <ul className="picked">
              {picked.map((t) => (
                <li key={t.id}>
                  <strong>{t.email}</strong>
                  <span>
                    {t.currency} {formatPrice(t.price)}
                  </span>
                </li>
              ))}
            </ul>
            <p>
              <strong>You can’t undo this or take your email back.</strong> You can still choose more tenders until choosing ends.
            </p>
            <div className="dialog-actions">
              <button type="button" className="secondary" disabled={busy} onClick={() => setAsking(false)}>
                Go back
              </button>
              <button type="button" className="primary" disabled={busy} onClick={() => void award()}>
                Choose and share email
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}

function RequestHeader({ request, children }: { request: MyRequest; children: ReactNode }) {
  return (
    <header className="request-header">
      <div className="request-text">
        <h1>{request.title}</h1>
        <Tags tags={request.tags} />
        <p className="written muted">{request.description}</p>
      </div>
      {children}
    </header>
  );
}

function Tender({ tender, children }: { tender: ReceivedTender; children: ReactNode }) {
  return (
    <article className="tender">
      <div className="tender-price">
        {tender.currency} {formatPrice(tender.price)}
      </div>
      <div className="tender-text">
        <div className="tender-from">
          <strong>{tender.email}</strong>
          <span className="muted small">Submitted {formatTime(tender.createdAt)}</span>
        </div>
        <p className="written">{tender.message}</p>
      </div>
      <div className="tender-choice">{children}</div>
    </article>
  );
}

// --- A request that is no longer on the platform ---

function PastPage({ request }: { request: MyRequest }) {
  const { tenders } = request;
  return (
    <>
      <RequestHeader request={request}>
        <dl className="past-dates">
          <dt>Tenders closed</dt>
          <dd>{formatTime(request.expiresAt)}</dd>
          <dt>Choosing ended</dt>
          <dd>{formatTime(request.expiresAt + RETENTION)}</dd>
        </dl>
        <p className="muted small">{PAST_NOTE}</p>
      </RequestHeader>
      <section className="tenders">
        <h2 className="list-title">{tenders.length ? count(tenders.length, "chosen tender") : "None chosen"}</h2>
        {!tenders.length && <p className="empty">You didn’t choose a tender before choosing ended. Only tenders you choose are saved on this computer.</p>}
        {tenders.map((t) => (
          <Tender key={t.id} tender={t}>
            <CopyEmail email={t.email} />
          </Tender>
        ))}
      </section>
    </>
  );
}

function CopyEmail({ email }: { email: string }) {
  const { copied, copy } = useCopy(email);
  return (
    <button type="button" className="secondary" aria-label={`Copy ${email}`} onClick={copy}>
      {copied ? "Copied" : "Copy email"}
    </button>
  );
}

/** The time for tenders and the time for choosing, to scale, with a mark at today. */
function Timeline({ request }: { request: MyRequest }) {
  const now = unixNow();
  const end = request.expiresAt + RETENTION;
  const open = request.expiresAt - request.createdAt;
  const position = Math.min(Math.max((now - request.createdAt) / (end - request.createdAt), 0), 1) * 100;
  const inOpen = Math.min(((now - request.createdAt) / open) * 100, 100);
  return (
    <div className="timeline">
      <div className="timeline-bar">
        <div className="timeline-open" style={{ flex: open }} />
        <div className="timeline-choosing" style={{ flex: RETENTION }} />
        <div className="timeline-now" style={{ left: `${position}%` }} />
      </div>
      <div className="timeline-dates">
        <div style={{ flex: open }}>
          {now < request.expiresAt && (
            <span className="timeline-today" style={{ left: `clamp(0px, calc(${inOpen}% - 10px), calc(100% - 64px))` }}>
              <strong>{formatDate(now)}</strong>
              <span className="muted">Today</span>
            </span>
          )}
        </div>
        <div className="timeline-ends" style={{ flex: RETENTION }}>
          <span>
            <strong>{formatTime(request.expiresAt)}</strong>
            <span className="muted">{now < request.expiresAt ? "Tenders close" : "Tenders closed"}</span>
          </span>
          <span>
            <strong>{formatTime(end)}</strong>
            <span className="muted">Choosing ends</span>
          </span>
        </div>
      </div>
    </div>
  );
}

// --- New request ---

const REVEALING = ["Your company or brand name", "Names of people", "Email addresses", "Phone numbers", "Web addresses"];

function NewRequest({ draft, onDraft, onPublished }: { draft: Draft; onDraft(draft: Draft): void; onPublished(id: string): void }) {
  const id = useId();
  const [checked, setChecked] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const { busy, error, setError, run } = useCall();
  const change = (part: Partial<Draft>) => {
    onDraft({ ...draft, ...part });
    setError(null);
  };
  const problems = {
    title: isValidTitle(draft.title) ? null : draft.title.trim() ? `The title can have up to ${MAX_TITLE} characters.` : "Enter a title.",
    description: isValidDescription(draft.description)
      ? null
      : draft.description.trim()
        ? `The description can have up to ${MAX_DESCRIPTION.toLocaleString("en")} characters.`
        : "Enter a description.",
    tags: draft.tags.length ? null : "Pick at least one tag.",
  };
  const problem = (name: keyof typeof problems) => (
    <span role="alert" id={`${id}${name}`} className="error">
      {checked && problems[name]}
    </span>
  );
  // In the order of the list, whatever the order of the clicks.
  const tags = TAG_GROUPS.flatMap((g) => g.tags).filter((t) => draft.tags.includes(t));

  return (
    <div className="page">
      <form
        className="new-request"
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(true);
          if (!Object.values(problems).some(Boolean)) setReviewing(true);
        }}
      >
        <h1>New request</h1>
        <label className="field">
          Title
          <input
            type="text"
            value={draft.title}
            aria-invalid={checked && !!problems.title}
            aria-describedby={`${id}title`}
            onChange={(event) => change({ title: event.target.value })}
          />
          {problem("title")}
        </label>
        <label className="field">
          Description
          <textarea
            rows={5}
            value={draft.description}
            aria-invalid={checked && !!problems.description}
            aria-describedby={`${id}description`}
            onChange={(event) => change({ description: event.target.value })}
          />
          {problem("description")}
        </label>
        <div className="new-tags">
          <div className="new-tags-title">
            <strong>Tags</strong>
            <span className="muted small">Pick at least one. Sellers use tags to find requests.</span>
          </div>
          <TagPicker groups={TAG_GROUPS} picked={draft.tags} onPick={(tag) => change({ tags: toggled(draft.tags, tag) })} />
          {problem("tags")}
        </div>
        <label className="field">
          Days open for tenders
          <span className="days">
            <input type="range" min={1} max={MAX_DAYS} value={draft.days} onChange={(event) => change({ days: Number(event.target.value) })} />
            <output>{count(draft.days, "day")}</output>
          </span>
          <span className="hint">
            Tenders close on {formatDate(unixNow() + draft.days * DAY)}. You then have 7 more days to choose. You can’t close a request early.
          </span>
        </label>
        <div>
          <button type="submit" className="primary">
            Review and publish
          </button>
        </div>
      </form>
      {reviewing && (
        <Dialog className="dialog review" labelledBy="review" onClose={() => !busy && setReviewing(false)}>
          <div>
            <h2 id="review">Remove anything that could identify you</h2>
            <p>All sellers and the platform operator can read this request once you publish it.</p>
          </div>
          <div className="review-text">
            <strong>{draft.title}</strong>
            <p className="written">{draft.description}</p>
            <div className="muted small">Tags: {tags.join(", ")}</div>
          </div>
          <div className="review-list">
            <strong>Check that it does not include:</strong>
            <ul>
              {REVEALING.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </div>
          <ErrorText code={error} />
          <div className="dialog-actions">
            <button type="button" className="secondary" disabled={busy} onClick={() => setReviewing(false)}>
              Edit request
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void run(async () => onPublished(await unwrap(bridge.publish({ ...draft, tags }))))}
            >
              Publish request
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

start(bridge, App);
