// One user's document (the meal plan or the shopping list) during one session: the version last
// read, the changes not saved yet, and the one request at a time that brings the two together.
// useUserDocument connects it to React and to the page's events.
import type { UserDocument } from '../types/kitchen';
import { applyChange, replayChanges, type DocumentChange } from '../utils/documentChange';
import { findLosses, hasLosses, lossesText, NO_LOSSES } from '../utils/documentLosses';
import {
  failureText,
  IncompleteDocumentError,
  incompleteText,
  isWorthRetrying,
  mayHaveBeenSaved,
  requestedWaitMs,
} from '../utils/documentSaveErrors';
import { SaveTimer, waitAtMost } from '../utils/documentSaveTimer';
import { isPreconditionFailed, isSessionExpired, reportError } from '../utils/errors';
import { deepFreeze, sameValue } from '../utils/kitchenSanitize';
import type { DocumentApi, StoredDocument } from './kitchenApi';
import { NEVER_SAVED } from './kitchenLocal';

export interface DocumentSnapshot<T> extends Pick<UserDocument<T>, 'value' | 'status' | 'saving' | 'problem'> {
  /** More is stored than this version of the app can hold, so no change is saved. `problem` says so. */
  incomplete: boolean;
}

/** How often one save starts again on a newer version before it is reported as a problem. */
export const MAX_CONFLICTS = 4;
/** A document opened again after this long is read again. */
export const STALE_AFTER_MS = 5 * 60_000;

export class UserDocumentStore<T> {
  private base: T;
  private shown: T;
  /** The version of `base`; null until the document was read. */
  private etag: string | null = null;
  /** What was stored with `base` that is not in it. */
  private rest: Pick<StoredDocument<T>, 'unknown' | 'incomplete'> = {};
  /** Changes made to `base` that are not known to be stored, oldest first. */
  private pending: DocumentChange<T>[] = [];
  /** A save of `base` got no answer, so even an unchanged document must be saved to be sure. */
  private outcomeUnknown = false;
  /** The last save of `base` that failed, to look for in the next version; it had `count` changes. */
  private unconfirmed: { sent: T; count: number } | null = null;
  private wantsLoad = false;
  private saveDue = false;
  private busy = false;
  private held = false;
  private closed = false;
  /** Bumped by `clear`: an answer to an earlier request is ignored. */
  private epoch = 0;
  private working: Promise<void> = Promise.resolve();
  private readonly timer = new SaveTimer(() => this.flush());
  /** How many changes the save under way has that the browser finishes without this page. */
  private outlivingPage = 0;
  private failure: string | null = null;
  /** What was refused of the user's changes. Told until the next change. */
  private losses = NO_LOSSES;
  private loadedAt = 0;
  private loadAbort: AbortController | null = null;
  private readonly listeners = new Set<() => void>();
  private snapshot: DocumentSnapshot<T>;

  constructor(
    private readonly api: DocumentApi<T>,
    /** True while the session the store was opened in still is the current one. */
    readonly isCurrent: () => boolean,
    private readonly onSessionExpired: () => void
  ) {
    this.base = this.shown = deepFreeze(api.kind.empty);
    this.snapshot = this.takeSnapshot();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): DocumentSnapshot<T> => this.snapshot;

  /** A view needs the document: reads it unless that was done lately. */
  readonly need = (): void => {
    if (this.etag !== null) {
      if (this.pending.length > 0 || Date.now() - this.loadedAt < STALE_AFTER_MS) return;
      this.wantsLoad = true;
    }
    this.start();
  };

  /** See UserDocument in types/kitchen.ts, and useUserDocument for what a change must be. */
  readonly update = (change: DocumentChange<T>): void => {
    if (this.closed || !this.isCurrent()) return;
    const { value, refusal } = applyChange(this.api.kind, change, this.shown);
    this.losses = { ...NO_LOSSES, refusal };
    // Before the document was read, a change of nothing ("remove this") may still matter.
    if (value !== null && (this.etag === null || !sameValue(value, this.shown))) {
      this.pending.push(change);
      this.shown = value;
      if (!this.held) this.timer.saveSoon();
      if (this.etag === null) this.start();
    }
    this.emit();
  };

  readonly reload = (): void => {
    this.settled();
    this.losses = NO_LOSSES;
    this.wantsLoad = true;
    this.saveDue = this.pending.length > 0;
    this.timer.stop();
    this.start();
    this.emit();
  };

  /** Saves what is not saved yet now, instead of after the delay. */
  readonly flush = (): void => {
    this.timer.stop();
    if (this.pending.length === 0) return;
    this.saveDue = true;
    this.start();
  };

  /** The page may be about to close: saves now. True when that would still lose a change. */
  readonly losesOnLeave = (): boolean => {
    const failed = this.failure !== null;
    this.flush();
    return this.pending.length > (failed ? 0 : this.outlivingPage);
  };

  /** Saves now and waits, but no longer than `limitMs`. True when every change is stored. */
  readonly saveNow = async (limitMs: number): Promise<boolean> => {
    this.flush();
    await waitAtMost(this.working, limitMs);
    return this.isCurrent() && this.pending.length === 0 && !hasLosses(this.losses);
  };

  /** Sends nothing more until `release` or `clear`; resolves when the request under way ended. */
  readonly hold = async (): Promise<void> => {
    this.held = true;
    this.timer.stop();
    await this.working;
  };

  /** Ends `hold`. The document is read again, because it may have been deleted meanwhile. */
  readonly release = (): void => {
    this.held = false;
    if (this.etag !== null || this.pending.length > 0) this.reload();
  };

  /** This document was deleted: empties it and drops its changes and every late answer. */
  readonly clear = (): void => {
    this.epoch += 1;
    this.loadAbort?.abort();
    this.reset(NEVER_SAVED);
    this.held = false;
    this.loadedAt = Date.now();
    this.emit();
    this.api.forget();
  };

  /**
   * The view or the session is gone. In a session that goes on, unsaved changes are sent once
   * more; after its end everything is dropped and nothing is sent.
   */
  close(): void {
    this.closed = true;
    this.timer.stop();
    if (!this.isCurrent()) this.reset(null);
    if (this.pending.length === 0) this.loadAbort?.abort();
    else this.flush();
  }

  private reset(etag: string | null): void {
    this.timer.stop();
    this.base = this.shown = deepFreeze(this.api.kind.empty);
    this.etag = etag;
    this.rest = {};
    this.pending = [];
    this.unconfirmed = null;
    this.outcomeUnknown = this.wantsLoad = this.saveDue = false;
    this.settled();
    this.losses = NO_LOSSES;
  }

  private start(): void {
    if (!this.busy && !this.held) this.working = this.work();
  }

  /** Reads and saves, one request at a time, until nothing is due. Never rejects. */
  private async work(): Promise<void> {
    this.busy = true;
    this.emit();
    let conflicts = 0;
    while (!this.held && this.isCurrent() && !(this.closed && this.pending.length === 0)) {
      const { epoch } = this;
      const loading = this.etag === null || this.wantsLoad;
      if (!loading && !(this.saveDue && this.pending.length > 0)) break;
      try {
        await (loading ? this.load(epoch) : this.save(epoch));
      } catch (err) {
        // Emptied, or the session ended, while the request ran: its failure concerns nobody now.
        // The loop's condition decides whether there is anything left to do.
        if (this.isOver(epoch)) continue;
        if (!loading && isPreconditionFailed(err) && conflicts < MAX_CONFLICTS) {
          conflicts += 1;
          this.wantsLoad = this.saveDue = true;
          continue;
        }
        this.fail(err, loading);
        break;
      }
    }
    this.busy = false;
    if (!this.isCurrent()) this.reset(null);
    this.emit();
  }

  /** True for a request that `clear` or the end of the session made pointless. */
  private isOver(epoch: number): boolean {
    return epoch !== this.epoch || !this.isCurrent();
  }

  private async load(epoch: number): Promise<void> {
    const abort = new AbortController();
    this.loadAbort = abort;
    const stored = await this.api.load({ signal: abort.signal, isSessionCurrent: this.isCurrent });
    if (this.isOver(epoch)) return;
    this.wantsLoad = false;
    this.adopt(stored);
  }

  private async save(epoch: number): Promise<void> {
    const { base, shown, etag } = this;
    const count = this.pending.length;
    this.saveDue = false;
    if (etag === null || (!this.outcomeUnknown && sameValue(base, shown))) {
      this.pending = [];
      this.settled();
      return;
    }
    const { unknown, incomplete } = this.rest;
    if (incomplete) throw new IncompleteDocumentError();
    const onSend = (outlivesPage: boolean) => {
      this.outlivingPage = outlivesPage ? count : 0;
    };
    let stored: StoredDocument<T>;
    try {
      stored = await this.api.save(shown, etag, { isSessionCurrent: this.isCurrent, onSend, unknown });
    } catch (err) {
      if (epoch === this.epoch) {
        // Looked for even when the store refused it (a 412): a browser may resend a request by
        // itself, and then the refusal answers its second try.
        this.unconfirmed = { sent: shown, count };
        this.outcomeUnknown ||= mayHaveBeenSaved(err);
      }
      throw err;
    } finally {
      this.outlivingPage = 0;
    }
    if (this.isOver(epoch)) return;
    this.pending.splice(0, count);
    this.unconfirmed = null;
    this.adopt(stored);
  }

  /** A version from the store becomes the base, with the changes not saved yet on top of it. */
  private adopt({ value, etag, ...rest }: StoredDocument<T>): void {
    const { base, shown, unconfirmed } = this;
    // Exactly what was sent: that save was stored, and only its answer was lost.
    if (unconfirmed && sameValue(value, unconfirmed.sent)) this.pending.splice(0, unconfirmed.count);
    this.unconfirmed = null;
    this.outcomeUnknown = false;
    this.base = deepFreeze(value);
    this.etag = etag;
    this.rest = rest;
    this.loadedAt = Date.now();
    const replay = replayChanges(this.api.kind, this.pending, this.base);
    this.shown = replay.value;
    this.pending = replay.kept;
    this.losses = findLosses(this.api.kind, { base, shown }, replay, this.losses);
    if (!this.saveDue || this.pending.length === 0) this.settled();
    this.emit();
  }

  private settled(): void {
    this.failure = null;
    this.timer.forgetFailures();
  }

  private fail(err: unknown, loading: boolean): void {
    reportError(`${loading ? 'Load' : 'Save'} the ${this.api.kind.name}`, err);
    const unsaved = this.pending.length > 0;
    const retry = unsaved && !this.closed && isWorthRetrying(err);
    this.failure = failureText(err, this.api.kind, unsaved, retry);
    if (retry && !this.held) this.timer.retryLater(requestedWaitMs(err));
    // A renewal that failed once, for example without a network, gives a 401 too. So it does not end
    // a session with something to lose: the next try may work, and signing out is up to the user.
    // Last, because useKitchen keeps the session while the other document has something unsaved.
    if (isSessionExpired(err) && !unsaved) this.onSessionExpired();
  }

  private takeSnapshot(): DocumentSnapshot<T> {
    const failed = this.failure !== null && !this.busy;
    const incomplete = this.rest.incomplete === true;
    const trouble = this.failure ?? (incomplete ? incompleteText(this.api.kind) : null);
    const problem = [lossesText(this.api.kind, this.losses), trouble].filter((text) => text !== null).join(' ');
    return {
      value: this.shown,
      status: this.etag !== null ? 'ready' : failed ? 'failed' : 'loading',
      saving: this.pending.length > 0,
      problem: problem || null,
      incomplete,
    };
  }

  private emit(): void {
    this.snapshot = this.takeSnapshot();
    for (const listener of this.listeners) listener();
  }
}
