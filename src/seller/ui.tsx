import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { BackupPage, Envelope, ErrorText, Frame, Icon, RefreshButton, start, TagPicker, Tags, toggled, unwrap, useCall, Welcome, PAST_NOTE, useCopy } from "../ui/common.tsx";
import type { Brand } from "../ui/common.tsx";
import { count, formatPrice, formatTime, parsePrice, timeLeft } from "../ui/format.ts";
import { isValidMessage, isValidPrice, MAX_MESSAGE, TAG_GROUPS } from "../protocol/validate.ts";
import { RETENTION } from "../shared.ts";
import type { SearchQuery } from "../app/operator.ts";
import type { SellerBridge } from "../shared.ts";
import type { ChosenTender, MyTender, OpenRequest, SellerState } from "./service.ts";

const bridge = window.tender as SellerBridge;

const brand: Brand = {
  name: "Requestack Seller",
  patternSize: [24, 12],
  pattern: (
    <path
      d="M0 3Q6 -3 12 3T24 3M0 7Q6 1 12 7T24 7M0 11Q6 5 12 11T24 11M0 15Q6 9 12 15T24 15"
      stroke="#fff"
      strokeOpacity=".7"
      strokeWidth="1.2"
      fill="none"
    />
  ),
};

const CURRENCIES = ["TWD", "USD"];

interface Draft {
  currency: string;
  price: string;
  message: string;
}
const EMPTY_DRAFT: Draft = { currency: "TWD", price: "", message: "" };

type View = { page: "find"; open?: OpenRequest } | { page: "mine"; openId?: string } | { page: "backup" };

function App({ state }: { state: SellerState }) {
  const [view, setView] = useState<View>({ page: "find" });
  const search = useSearch();
  // Kept while the user looks at other pages. A sent tender can't be written again.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  useScrollMemory(view.page + ("open" in view && view.open ? view.open.id : "") + ("openId" in view ? view.openId : ""));
  if (!state.email) {
    return (
      <Welcome
        bridge={bridge}
        brand={brand}
        title="Only the buyer can read your price"
        text="Other sellers and the platform operator can’t see your price or message. If you are chosen, you get the buyer’s email."
      />
    );
  }

  const mine = [...state.chosen, ...state.waiting, ...state.past];
  const openTender = view.page === "mine" ? mine.find((t) => t.id === view.openId) : undefined;
  const openRequest = view.page === "find" ? view.open : undefined;
  const item = (page: "find" | "mine", label: string, open: () => void) => (
    <button type="button" className="nav-item" aria-current={view.page === page ? "page" : undefined} onClick={open}>
      {label}
    </button>
  );
  const menu = (
    <div className="nav-list">
      {item("find", "Find requests", () => setView({ page: "find" }))}
      {item("mine", "My tenders", () => setView({ page: "mine" }))}
    </div>
  );
  return (
    <Frame
      bridge={bridge}
      brand={brand}
      email={state.email}
      problem={state.problem}
      menu={menu}
      backupOpen={view.page === "backup"}
      onBackup={() => setView({ page: "backup" })}
      signOutConsequences={
        <>
          <p>
            <strong>The tenders you submitted stay on the platform, and a buyer can still choose them.</strong> This app then shows you neither the choice nor
            the buyer’s email, unless you restore a backup file of your current keys.
          </p>
          <p>After the next sign-in you are a new seller. My tenders starts empty, and you can submit another tender on the same requests. The buyer sees both.</p>
          <p>An older backup file doesn’t include past tenders you were chosen for after you exported it.</p>
        </>
      }
    >
      {view.page === "find" && !openRequest && <FindPage search={search} onOpen={(open) => setView({ page: "find", open })} />}
      {openRequest && (
        <Details request={openRequest} back="Back to results" onBack={() => setView({ page: "find" })} timeLeftShown>
          <TenderPanel
            key={openRequest.id}
            request={openRequest}
            sent={mine.find((t) => t.request.id === openRequest.id)}
            draft={drafts[openRequest.id] ?? EMPTY_DRAFT}
            onDraft={(draft) => setDrafts({ ...drafts, [openRequest.id]: draft })}
            onViewMine={() => setView({ page: "mine" })}
          />
        </Details>
      )}
      {view.page === "mine" && !openTender && <MinePage state={state} onOpen={(openId) => setView({ page: "mine", openId })} />}
      {openTender && (
        <Details
          request={openTender.request}
          back="Back to My tenders"
          onBack={() => setView({ page: "mine" })}
          note={state.past.some((t) => t === openTender) ? PAST_NOTE : undefined}
        >
          <MyTenderPanel tender={openTender} />
        </Details>
      )}
      {view.page === "backup" && (
        <BackupPage
          bridge={bridge}
          contents="The file holds your keys, your sign-in certificate and everything saved for the tenders you were chosen for: the request, your tender and the buyer’s email. If you lose this computer, only this file lets you read your tenders again."
          reminder={
            <>
              <strong>Export again after you are chosen.</strong> Older backup files don’t include tenders chosen later.
            </>
          }
        />
      )}
    </Frame>
  );
}

/** Opens each page at the top, and a page the user goes back to where it was. */
function useScrollMemory(page: string): void {
  const positions = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const main = document.getElementById("main");
    if (!main) return;
    const lists = ["find", "mineundefined"];
    main.scrollTop = lists.includes(page) ? (positions.current.get(page) ?? 0) : 0;
    const remember = () => positions.current.set(page, main.scrollTop);
    main.addEventListener("scroll", remember);
    return () => main.removeEventListener("scroll", remember);
  }, [page]);
}

// --- Find requests ---

type Search = ReturnType<typeof useSearch>;

/** The words and tags that the user edits, and the results of the last search that was sent. */
function useSearch() {
  const [text, setText] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [results, setResults] = useState<{ query: SearchQuery; found: OpenRequest[]; cursor: string | null } | null>(null);
  const { busy, error, run } = useCall();

  const search = () =>
    run(async () => {
      const query = { text, tags };
      const answer = await unwrap(bridge.search(query));
      setResults({ query, found: answer.requests, cursor: answer.nextCursor });
    });
  const more = () =>
    run(async () => {
      const { query, found, cursor } = results!;
      const answer = await unwrap(bridge.search({ ...query, cursor: cursor! }));
      const added = answer.requests.filter((r) => !found.some((f) => f.id === r.id));
      setResults({ query, found: [...found, ...added], cursor: answer.nextCursor });
    });
  return { text, setText, tags, setTags, results, search, more, busy, error };
}

function FindPage({ search, onOpen }: { search: Search; onOpen(request: OpenRequest): void }) {
  const { text, setText, tags, setTags, results, more, busy, error } = search;
  const [choosing, setChoosing] = useState(false);
  const pick = (tag: string) => setTags(toggled(tags, tag));
  return (
    <>
      <form
        role="search"
        className="find-header"
        onSubmit={(event) => {
          event.preventDefault();
          void search.search();
        }}
      >
        <h1>Find requests</h1>
        <div className="find-words">
          <input
            type="search"
            aria-label="Search titles and descriptions"
            placeholder="Search titles and descriptions"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <button type="submit" className="primary icon-button" aria-label="Search" title="Search" disabled={busy}>
            <Icon name="search" />
          </button>
        </div>
        <div className="find-tags">
          {tags.map((tag) => (
            <button key={tag} type="button" className="active-tag" aria-label={`Remove tag ${tag}`} onClick={() => pick(tag)}>
              {tag}
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12">
                <path d="M2 2L10 10M10 2L2 10" stroke="#fff" strokeWidth="1.8" />
              </svg>
            </button>
          ))}
          <button type="button" className="secondary" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>
            {choosing ? "Hide tags" : "Choose tags"}
          </button>
          {tags.length > 0 && <span className="muted small">Shows requests with any of these tags</span>}
        </div>
        {choosing && (
          <div className="tag-panel">
            <TagPicker groups={TAG_GROUPS} picked={tags} onPick={pick} />
          </div>
        )}
      </form>
      <section aria-label="Search results" className="results">
        <ErrorText code={error} />
        {!results && !error && <p className="empty">{busy ? "Searching" : "Enter words or pick tags, then search. Leave both empty to list all requests."}</p>}
        {results && (
          <>
            <div className="results-title">
              {results.cursor ? `First ${count(results.found.length, "request")}` : count(results.found.length, "request")}, newest first
            </div>
            {results.found.map((r) => (
              <article key={r.id} className="result opens">
                <div className="result-text">
                  <button type="button" className="open" onClick={() => onOpen(r)}>
                    {r.title}
                  </button>
                  <span className="written excerpt">{r.description}</span>
                  <Tags tags={r.tags} />
                </div>
                <div className="result-time">
                  <strong>{timeLeft(r.expiresAt)}</strong>
                  <span className="muted small">Closes {formatTime(r.expiresAt)}</span>
                </div>
              </article>
            ))}
            {!results.found.length && !results.cursor && (
              <p className="empty">
                {results.query.text.trim() || results.query.tags.length ? "No matching requests. Try fewer words or add more tags." : "No requests accept tenders right now."}
              </p>
            )}
            {results.cursor && (
              <button type="button" className="secondary more" disabled={busy} onClick={() => void more()}>
                Show more
              </button>
            )}
          </>
        )}
      </section>
    </>
  );
}

// --- One request, with a panel beside it ---

function Details({ request, back, onBack, note, timeLeftShown = false, children }: {
  request: OpenRequest;
  back: string;
  onBack(): void;
  note?: string | undefined;
  timeLeftShown?: boolean;
  children: ReactNode;
}) {
  const closed = Date.now() / 1000 >= request.expiresAt;
  const left = timeLeft(request.expiresAt);
  return (
    <div className="details">
      <article>
        <button type="button" className="link" onClick={onBack}>
          {back}
        </button>
        <h1>{request.title}</h1>
        <Tags tags={request.tags} />
        <p className="written description">{request.description}</p>
        <dl>
          <dt>Tenders close</dt>
          <dd className={timeLeftShown ? "strong" : ""}>
            {formatTime(request.expiresAt)}
            {(timeLeftShown || (closed && !note)) && ` (${left[0]!.toLowerCase()}${left.slice(1)})`}
          </dd>
          <dt>Choosing ends</dt>
          <dd>{formatTime(request.expiresAt + RETENTION)}</dd>
        </dl>
        {note && <p className="muted small">{note}</p>}
      </article>
      {children}
    </div>
  );
}

function TenderPanel({ request, sent, draft, onDraft, onViewMine }: {
  request: OpenRequest;
  sent: MyTender | undefined;
  draft: Draft;
  onDraft(draft: Draft): void;
  onViewMine(): void;
}) {
  const id = useId();
  const [checked, setChecked] = useState(false);
  const { busy, error, run } = useCall();
  if (sent) {
    return (
      <section className="panel">
        <h2>Tender submitted</h2>
        <div className="my-price">
          {sent.currency} {formatPrice(sent.price)}
        </div>
        <p className="written">{sent.message}</p>
        <p>If the buyer chooses you, their email appears in My tenders. This app doesn’t send email notifications.</p>
        <button type="button" className="primary" onClick={onViewMine}>
          View my tenders
        </button>
      </section>
    );
  }
  if (Date.now() / 1000 >= request.expiresAt) {
    return (
      <section className="panel">
        <h2>Tenders are closed</h2>
        <p>This request no longer accepts tenders.</p>
      </section>
    );
  }

  const price = parsePrice(draft.price);
  const problems = {
    price: isValidPrice(price) ? null : "Enter a price with digits only, such as 480,000 or 1250.50.",
    message: isValidMessage(draft.message)
      ? null
      : draft.message.trim()
        ? `The message can have up to ${MAX_MESSAGE.toLocaleString("en")} characters.`
        : "Enter a message.",
  };
  const problem = (name: keyof typeof problems) => (
    <span role="alert" id={`${id}${name}`} className="error">
      {checked && problems[name]}
    </span>
  );
  return (
    <form
      className="panel"
      onSubmit={(event) => {
        event.preventDefault();
        setChecked(true);
        if (problems.price || problems.message) return;
        void run(() => unwrap(bridge.submit({ requestId: request.id, price, currency: draft.currency, message: draft.message })));
      }}
    >
      <h2>Write your tender</h2>
      <div className="price-row">
        <label className="field">
          Currency
          <select value={draft.currency} onChange={(event) => onDraft({ ...draft, currency: event.target.value })}>
            {CURRENCIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Price
          <input
            type="text"
            inputMode="decimal"
            className="price-input"
            value={draft.price}
            aria-invalid={checked && !!problems.price}
            aria-describedby={`${id}price`}
            onChange={(event) => onDraft({ ...draft, price: event.target.value })}
          />
        </label>
      </div>
      {problem("price")}
      <label className="field">
        Message
        <textarea
          rows={8}
          value={draft.message}
          aria-invalid={checked && !!problems.message}
          aria-describedby={`${id}message`}
          onChange={(event) => onDraft({ ...draft, message: event.target.value })}
        />
        {problem("message")}
      </label>
      <p>
        <strong>You can submit one tender per request. You can’t edit or withdraw it.</strong>
      </p>
      <ErrorText code={error} />
      <button type="submit" className="primary" disabled={busy}>
        Submit tender
      </button>
    </form>
  );
}

// --- My tenders ---

function MinePage({ state, onOpen }: { state: SellerState; onOpen(id: string): void }) {
  const { chosen, waiting, past } = state;
  const list = (title: string, tenders: (MyTender | ChosenTender)[], note?: string) =>
    tenders.length > 0 && (
      <section>
        <div className="list-title">
          <h2>
            {title} ({tenders.length})
          </h2>
          {note && <span className="muted small">{note}</span>}
        </div>
        {tenders.map((t) => (
          <article key={t.id} className="mine opens">
            <div className="mine-title">
              <button type="button" className="open" onClick={() => onOpen(t.id)}>
                {t.request.title}
              </button>
            </div>
            <div className="mine-price">
              <span className="muted small">My price</span>
              <strong>
                {t.currency} {formatPrice(t.price)}
              </strong>
            </div>
            {"buyerEmail" in t ? (
              <BuyerEmail email={t.buyerEmail} />
            ) : (
              <div className="mine-end">
                <span className="muted small">Choosing ends</span>
                <span>{formatTime(t.request.expiresAt + RETENTION)}</span>
              </div>
            )}
          </article>
        ))}
      </section>
    );
  return (
    <div className="page mine-page">
      <div className="mine-heading">
        <h1>My tenders</h1>
        <RefreshButton bridge={bridge} problem={state.problem} />
      </div>
      {list("Chosen", chosen)}
      {list("Waiting for buyer", waiting)}
      {list("Past", past, PAST_NOTE)}
      {!chosen.length && !waiting.length && !past.length && (
        <p className="empty">{state.loaded ? "You haven’t submitted a tender yet. Open a request in Find requests to write one." : !state.problem && "Loading"}</p>
      )}
    </div>
  );
}

function BuyerEmail({ email }: { email: string }) {
  const { copied, copy } = useCopy(email);
  return (
    <div className="mine-email">
      <div>
        <span className="muted small">Buyer’s email</span>
        <strong>{email}</strong>
      </div>
      <button type="button" className="secondary" aria-label={`Copy ${email}`} onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function MyTenderPanel({ tender }: { tender: MyTender | ChosenTender }) {
  const email = "buyerEmail" in tender ? tender.buyerEmail : null;
  const { copied, copy } = useCopy(email ?? "");
  return (
    <div className="panel-with-envelope">
      {email && (
        <section aria-label="Buyer’s email">
          <Envelope brand={brand} label="Buyer’s email" email={email} />
          <div className="copy-email">
            <button type="button" className="primary full" onClick={copy}>
              {copied ? "Copied" : "Copy email"}
            </button>
          </div>
        </section>
      )}
      <section className="my-tender">
        <h2>My tender</h2>
        <div className="my-price">
          {tender.currency} {formatPrice(tender.price)}
        </div>
        <p className="written">{tender.message}</p>
        <span className="muted small">Submitted {formatTime(tender.createdAt)}</span>
      </section>
    </div>
  );
}

start(bridge, App);
