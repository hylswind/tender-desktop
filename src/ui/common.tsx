// The parts that both apps share: the frame, sign-in, and backup and restore.
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { AccountState } from "../app/account.ts";
import type { AppError, Result } from "../app/errors.ts";
import type { Bridge, CommonCalls } from "../shared.ts";
import { message } from "./messages.ts";

type CommonBridge = Bridge<CommonCalls, AccountState>;

/** Unwraps the answer of a call to the main process. */
export async function unwrap<T>(answer: Promise<Result<T>>): Promise<T> {
  const result = await answer;
  if (!result.ok) throw Object.assign(new Error(result.code), { code: result.code }) as AppError;
  return result.value;
}

/** Runs one call at a time and keeps the code of its error. */
export function useCall() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (call: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await call();
    } catch (e) {
      setError((e as Partial<AppError>).code ?? "internal");
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

/** Mounts the app and gives it the newest state from the main process. */
export function start<State extends AccountState>(bridge: { getState(): Promise<State>; onState(listener: (state: State) => void): void }, App: (props: { state: State }) => ReactNode): void {
  function Root() {
    const [state, setState] = useState<State | null>(null);
    useEffect(() => {
      bridge.onState(setState);
      void bridge.getState().then((first) => setState((current) => current ?? first));
    }, []);
    // Signing out leaves nothing of the user on the screens, such as drafts and search results.
    return state && <App key={state.email ? "user" : "nobody"} state={state} />;
  }
  createRoot(document.getElementById("root")!).render(<Root />);
}

// --- The envelope lining, a different pattern in each app ---

export interface Brand {
  name: string;
  pattern: ReactNode;
  patternSize: [number, number];
}

export function Lining({ brand }: { brand: Brand }) {
  const id = useId();
  const [width, height] = brand.patternSize;
  return (
    <svg className="lining" aria-hidden="true" width="100%" height="100%">
      <defs>
        <pattern id={id} width={width} height={height} patternUnits="userSpaceOnUse">
          {brand.pattern}
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="var(--lining)" />
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}

/** An open envelope with an email address in it. */
export function Envelope({ brand, label, email }: { brand: Brand; label: string; email: string }) {
  return (
    <div className="envelope">
      <Lining brand={brand} />
      <svg className="flap" aria-hidden="true" viewBox="0 0 560 60" preserveAspectRatio="none">
        <path d="M0 0L280 52L560 0V60H0Z" />
      </svg>
      <div className="letter">
        <div className="muted small">{label}</div>
        <div className="letter-email">{email}</div>
      </div>
    </div>
  );
}

function Logo({ brand }: { brand: Brand }) {
  return (
    <div className="logo">
      <div className="logo-mark">
        <Lining brand={brand} />
      </div>
      <strong>{brand.name}</strong>
    </div>
  );
}

// --- Small parts ---

/** Stands next to what the service has deleted. */
export const PAST_NOTE = "No longer on the platform. Saved on this computer.";

export function useCopy(text: string) {
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard.writeText(text).then(() => setCopied(true));
  return { copied, copy };
}

export const ErrorText = ({ code, id }: { code: string | null; id?: string }) => (
  <div role="alert" id={id}>
    {code && <p className="error">{message(code)}</p>}
  </div>
);

export const Tags = ({ tags }: { tags: string[] }) => (
  <div className="tags">
    {tags.map((tag) => (
      <span key={tag} className="tag">
        {tag}
      </span>
    ))}
  </div>
);

export function TagPicker({ groups, picked, onPick }: { groups: { name: string; tags: string[] }[]; picked: string[]; onPick(tag: string): void }) {
  return groups.map((group) => (
    <div key={group.name} className="tag-group">
      <span className="tag-group-name">{group.name}</span>
      <div className="tags">
        {group.tags.map((tag) => (
          <button key={tag} type="button" className="tag-button" aria-pressed={picked.includes(tag)} onClick={() => onPick(tag)}>
            {tag}
          </button>
        ))}
      </div>
    </div>
  ));
}

export const toggled = (list: string[], item: string) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

export function Dialog({ children, className, labelledBy, onClose }: { children: ReactNode; className: string; labelledBy: string; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current!.showModal(), []);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-labelledby={labelledBy}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {children}
    </dialog>
  );
}

const ICONS = {
  search: "M19 11a8 8 0 1 1-16 0a8 8 0 1 1 16 0M21 21l-4.35-4.35",
  refresh: "M23 4v6h-6M20.49 15a9 9 0 1 1-2.12-9.36L23 10",
  check: "M20 6L9 17l-5-5",
};

export const Icon = ({ name }: { name: keyof typeof ICONS }) => (
  <svg className="icon" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24">
    <path d={ICONS[name]} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Does now what the app does every minute. The frame shows the problem when it fails. */
export function RefreshButton({ bridge, problem }: { bridge: CommonBridge; problem: string | null }) {
  const [done, setDone] = useState(false);
  const { busy, error, run } = useCall();
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 2000);
    return () => clearTimeout(timer);
  }, [done]);
  const refresh = () =>
    run(async () => {
      setDone(false);
      await unwrap(bridge.refresh());
      setDone(true);
    });
  const succeeded = !busy && done && !problem && !error;
  const label = busy ? "Refreshing" : succeeded ? "Refreshed" : "Refresh";
  // Not disabled while busy, which would take the keyboard focus away.
  return (
    <button type="button" className="secondary icon-button refresh" aria-label={label} title={label} aria-busy={busy} onClick={() => !busy && void refresh()}>
      <Icon name={succeeded ? "check" : "refresh"} />
    </button>
  );
}

// --- Frame ---

/** Asks before it deletes the user's keys and data. */
function SignOutDialog({ bridge, consequences, onBackup, onClose }: { bridge: CommonBridge; consequences: ReactNode; onBackup(): void; onClose(): void }) {
  const id = useId();
  const { busy, error, run } = useCall();
  return (
    <Dialog className="dialog narrow" labelledBy={id} onClose={() => !busy && onClose()}>
      <h2 id={id}>Sign out and delete the data on this computer?</h2>
      <p>
        This deletes your keys and everything this app saved here. The next sign-in makes new keys, <strong>even with the same Google account</strong>.
      </p>
      {consequences}
      <ErrorText code={error} />
      <div className="dialog-actions">
        <button type="button" className="secondary" disabled={busy} onClick={onClose}>
          Go back
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void run(() => unwrap(bridge.signOut()))}>
          Sign out and delete
        </button>
        <button type="button" className="primary" disabled={busy} onClick={onBackup}>
          Back up first
        </button>
      </div>
    </Dialog>
  );
}

export function Frame({ bridge, brand, email, problem, menu, backupOpen, onBackup, signOutConsequences, children }: {
  bridge: CommonBridge;
  brand: Brand;
  email: string;
  problem: string | null;
  menu: ReactNode;
  backupOpen: boolean;
  onBackup(): void;
  /** What the user loses by signing out without a backup. */
  signOutConsequences: ReactNode;
  children: ReactNode;
}) {
  const [signingOut, setSigningOut] = useState(false);
  return (
    <div className="frame">
      <nav aria-label="Main menu">
        <Logo brand={brand} />
        {menu}
        <div className="nav-end">
          <button type="button" className="nav-item light" aria-current={backupOpen ? "page" : undefined} onClick={onBackup}>
            Backup and restore
          </button>
          <button type="button" className="nav-item light" onClick={() => setSigningOut(true)}>
            Sign out
          </button>
          <div className="nav-email">{email}</div>
        </div>
      </nav>
      <main id="main">
        {problem && (
          <p role="status" className="notice">
            {message(problem)} This app checks again every minute.
          </p>
        )}
        {children}
      </main>
      {signingOut && (
        <SignOutDialog
          bridge={bridge}
          consequences={signOutConsequences}
          onBackup={() => {
            setSigningOut(false);
            onBackup();
          }}
          onClose={() => setSigningOut(false)}
        />
      )}
    </div>
  );
}

// --- Before sign-in ---

function Cover({ brand, children }: { brand: Brand; children: ReactNode }) {
  return (
    <div className="cover">
      <div className="cover-flap">
        <Lining brand={brand} />
      </div>
      <main>{children}</main>
    </div>
  );
}

export function Welcome({ bridge, brand, title, text }: { bridge: CommonBridge; brand: Brand; title: string; text: string }) {
  const [restoring, setRestoring] = useState(false);
  const { busy, error, run } = useCall();
  if (restoring) {
    return (
      <Cover brand={brand}>
        <button type="button" className="link" onClick={() => setRestoring(false)}>
          Back to sign-in
        </button>
        <div className="cover-text">
          <Logo brand={brand} />
          <h1>Restore from a backup file</h1>
          <p>{RESTORE_TEXT}</p>
        </div>
        <RestoreForm bridge={bridge} wide />
      </Cover>
    );
  }
  return (
    <Cover brand={brand}>
      <div className="cover-text">
        <Logo brand={brand} />
        <h1 className="big">{title}</h1>
        <p>{text}</p>
      </div>
      <div className="cover-actions">
        <button type="button" className="primary" disabled={busy} onClick={() => void run(() => unwrap(bridge.signIn()))}>
          {busy ? "Continue in your browser" : "Sign in with Google"}
        </button>
        {busy ? (
          <button type="button" className="secondary" onClick={() => void bridge.cancelSignIn()}>
            Cancel
          </button>
        ) : (
          <button type="button" className="secondary" onClick={() => setRestoring(true)}>
            Restore from a backup file
          </button>
        )}
        <ErrorText code={error === "sign_in_cancelled" ? null : error} />
      </div>
      <p className="muted small">You sign in through your browser and stay signed in on this computer until you sign out.</p>
    </Cover>
  );
}

// --- Backup and restore ---

const RESTORE_TEXT = "This brings back everything as it was when you exported. You don’t need to sign in to Google again.";

function RestoreForm({ bridge, wide = false }: { bridge: CommonBridge; wide?: boolean }) {
  const id = useId();
  const [file, setFile] = useState<string | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [otherEmail, setOtherEmail] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const { busy, error, setError, run } = useCall();

  const choose = () =>
    run(async () => {
      const name = await unwrap(bridge.chooseBackup());
      if (name === null) return;
      setFile(name);
      setRestored(false);
    });
  const restore = (replace: boolean) =>
    run(async () => {
      setOtherEmail(null);
      const result = await unwrap(bridge.restoreBackup(passphrase, replace));
      if (result.status === "other_keys") {
        setOtherEmail(result.email);
        return;
      }
      setFile(null);
      setPassphrase("");
      setRestored(true);
    });

  const wrong = error === "wrong_passphrase";
  return (
    <form
      className={wide ? "restore wide" : "restore"}
      onSubmit={(event) => {
        event.preventDefault();
        void restore(false);
      }}
    >
      <div className="field">
        <strong>Backup file</strong>
        <div className="file">
          <button type="button" className="secondary" onClick={() => void choose()}>
            Choose file
          </button>
          <span className={file ? "" : "muted"}>{file ?? "No file chosen"}</span>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}pass`}>Passphrase</label>
        <input
          id={`${id}pass`}
          type="password"
          autoComplete="off"
          value={passphrase}
          aria-invalid={wrong}
          aria-describedby={`${id}error`}
          onChange={(event) => {
            setPassphrase(event.target.value);
            setError(null);
          }}
        />
        <div role="alert" id={`${id}error`}>
          {wrong && (
            <p className="error">
              <strong>Wrong passphrase.</strong> Nothing was restored. Enter the passphrase you set when you exported this file.
            </p>
          )}
          {error && !wrong && <p className="error">{message(error)}</p>}
        </div>
      </div>
      <div>
        <button type="submit" className={wide ? "primary full" : "secondary"} disabled={!file || !passphrase || wrong || busy}>
          Restore
        </button>
      </div>
      <p role="status" className="status">
        {restored && "Your data was restored."}
      </p>
      {otherEmail && (
        <Dialog className="dialog narrow" labelledBy={`${id}replace`} onClose={() => setOtherEmail(null)}>
          <h2 id={`${id}replace`}>Replace the data on this computer?</h2>
          <p>
            This file holds other keys, for <strong>{otherEmail}</strong>. If you restore it, the keys and data on this computer are deleted. Export
            them first if you may need them again.
          </p>
          <div className="dialog-actions">
            <button type="button" className="secondary" onClick={() => setOtherEmail(null)}>
              Go back
            </button>
            <button type="button" className="primary" onClick={() => void restore(true)}>
              Replace data
            </button>
          </div>
        </Dialog>
      )}
    </form>
  );
}

function ExportForm({ bridge }: { bridge: CommonBridge }) {
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const { busy, error, run } = useCall();
  const field = (label: string, value: string, set: (value: string) => void) => (
    <label className="field">
      {label}
      <input
        type="password"
        autoComplete="off"
        value={value}
        onChange={(event) => {
          set(event.target.value);
          setMismatch(false);
          setSaved(null);
        }}
      />
    </label>
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (first !== second) {
          setMismatch(true);
          return;
        }
        void run(async () => {
          const name = await unwrap(bridge.exportBackup(first));
          if (name === null) return;
          setFirst("");
          setSecond("");
          setSaved(name);
        });
      }}
    >
      {field("Set a passphrase", first, setFirst)}
      {field("Enter it again", second, setSecond)}
      <p className="muted small">If you forget the passphrase, the file can’t be opened. No one can reset it for you.</p>
      <div role="alert">
        {mismatch && <p className="error">The two passphrases are different. Enter the same one twice.</p>}
        {error && <p className="error">{message(error)}</p>}
      </div>
      <div>
        <button type="submit" className="primary" disabled={!first || !second || busy}>
          Export backup file
        </button>
      </div>
      <p role="status" className="status">
        {saved && `Saved as ${saved}.`}
      </p>
    </form>
  );
}

export function BackupPage({ bridge, contents, reminder }: { bridge: CommonBridge; contents: string; reminder: ReactNode }) {
  return (
    <div className="page">
      <h1>Backup and restore</h1>
      <div className="backup">
        <section>
          <h2>Export this computer’s data</h2>
          <p>{contents}</p>
          <ExportForm bridge={bridge} />
          <p className="callout">{reminder}</p>
        </section>
        <section>
          <h2>Restore from a backup file</h2>
          <p>{RESTORE_TEXT}</p>
          <RestoreForm bridge={bridge} />
        </section>
      </div>
    </div>
  );
}
