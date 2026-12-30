import { useId, useState } from "react";
import { BackupPage, Dialog, Envelope, ErrorText, Frame, start, TagPicker, Tags, toggled, unwrap, useCall, Welcome } from "../ui/common.tsx";
import type { Brand } from "../ui/common.tsx";
import { count, formatDate, formatPrice, formatTime, timeLeft } from "../ui/format.ts";
import { isValidDescription, isValidTitle, MAX_DESCRIPTION, MAX_TITLE, TAG_GROUPS } from "../protocol/validate.ts";
import { DAY, MAX_DAYS, RETENTION } from "../shared.ts";
import type { BuyerBridge } from "../shared.ts";
import type { BuyerState, Draft, MyRequest, ReceivedTender } from "./service.ts";

const bridge = window.tender as BuyerBridge;

const brand: Brand = {
  name: "Sealed Tender Buyer",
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
  const { email, requests } = state;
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

  const wanted = view?.page === "request" ? requests.find((r) => r.id === view.id) : undefined;
  // The start page, also after the open request has left the platform.
  const request = wanted ?? (!view || view.page === "request" ? requests[0] : undefined);
  const page = request ? "request" : view?.page === "backup" ? "backup" : "new";

  const menu = (
    <>
      <button type="button" className="primary full" onClick={() => setView({ page: "new" })}>
        New request
      </button>
      <div className="nav-list">
        <h2>My requests</h2>
        {requests.map((r) => (
          <button
            key={r.id}
            type="button"
            className="nav-request"
            aria-current={r === request ? "page" : undefined}
            onClick={() => setView({ page: "request", id: r.id })}
          >
            <span className="nav-title">{r.title}</span>
            <span>{summary(r.tenders)}</span>
            <span>{menuTime(r)}</span>
          </button>
        ))}
        {!requests.length && <p>{state.loaded ? "No requests yet" : state.problem ? "Not loaded" : "Loading"}</p>}
      </div>
    </>
  );
  return (
    <Frame brand={brand} email={email} problem={state.problem} menu={menu} backupOpen={page === "backup"} onBackup={() => setView({ page: "backup" })}>
      {request && <RequestPage key={request.id} request={request} email={email} />}
      {page === "backup" && (
        <BackupPage
          bridge={bridge}
          contents={`The file holds your keys, your sign-in certificate and the list of your ${requests.length ? count(requests.length, "request") : "requests"}. If you lose this computer, only this file can bring your requests back.`}
          reminder={
            <>
              <strong>Export again after you publish a request.</strong> Older backup files don’t include requests you publish later.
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

function summary(tenders: ReceivedTender[]): string {
  if (!tenders.length) return "No tenders yet";
  const chosen = tenders.filter((t) => t.chosen).length;
  return count(tenders.length, "tender") + (chosen ? `, ${chosen} chosen` : "");
}

function menuTime(request: MyRequest): string {
  const now = unixNow();
  if (now < request.expiresAt) {
    const left = timeLeft(request.expiresAt, now);
    return left === "Closes today" ? left : `${left} for tenders`;
  }
  return now < request.expiresAt + RETENTION ? `Closed. Choose by ${formatDate(request.expiresAt + RETENTION)}` : "Choosing has ended";
}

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
      <header className="request-header">
        <div className="request-text">
          <h1>{request.title}</h1>
          <Tags tags={request.tags} />
          <p className="written muted">{request.description}</p>
        </div>
        <Timeline request={request} />
      </header>
      <section className="tenders">
        <ErrorText code={error} />
        <h2 className="list-title">{summary(tenders)}</h2>
        {!tenders.length && unixNow() < request.expiresAt && <p className="empty">This app checks for new tenders every minute.</p>}
        {tenders.map((t) => (
          <article key={t.id} className="tender">
            <div className="tender-price">
              {t.currency} {formatPrice(t.price)}
            </div>
            <div className="tender-text">
              <div className="tender-from">
                <strong>{t.email}</strong>
                <span className="muted small">Submitted {formatTime(t.createdAt)}</span>
              </div>
              <p className="written">{t.message}</p>
            </div>
            <div className="tender-choice">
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
            </div>
          </article>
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
