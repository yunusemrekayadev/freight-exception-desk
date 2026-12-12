import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { translate, type Language } from './i18n';
import { api, apiError, metrics, operators, types, type Account, type Board, type Detail,
  type ExceptionRow, type FeedResponse } from './model';

@Component({
  selector: 'freight-desk',
  templateUrl: './desk.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DeskComponent {
  readonly language: Language = location.pathname.split('/')[1] === 'tr' ? 'tr' : 'en';
  readonly home = '/' + this.language;
  readonly caseId = location.pathname.split('/')[3];
  readonly alternateLanguage: Language = this.language === 'en' ? 'tr' : 'en';
  readonly metrics = metrics;
  readonly types = types;
  readonly operators = operators;
  readonly account = signal<Account | null>(null);
  readonly board = signal<Board | null>(null);
  readonly detail = signal<Detail | null>(null);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly feedEvent = signal<FeedResponse | null>(null);
  private readonly dateTime = new Intl.DateTimeFormat(this.language === 'tr' ? 'tr-TR' : 'en-GB', {
    timeZone: 'Europe/Istanbul', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
  private readonly currentFilter = signal(new URLSearchParams(location.search));
  readonly alternateUrl = () => '/' + this.alternateLanguage + (this.caseId ? '/exceptions/' + this.caseId : '') +
    (this.currentFilter().size ? '?' + this.currentFilter() : '');
  readonly search = () => this.currentFilter().get('q') ?? '';
  readonly state = () => this.currentFilter().get('state') ?? '';
  readonly category = () => this.currentFilter().get('type') ?? '';

  constructor() {
    document.documentElement.lang = this.language;
    document.title = this.t('hero') + ' | Freight Desk';
    void this.connect();
  }

  t(key: string) { return translate(this.language, key); }
  format(value: string) { return this.dateTime.format(new Date(value)); }
  href(id: string) { return this.home + '/exceptions/' + id; }
  status(row: ExceptionRow) { return row.escalatedAt && row.state !== 'resolved' ? 'escalated' : row.state; }

  async connect() {
    this.loading.set(true);
    this.error.set('');
    try {
      this.account.set(await api<Account>('/session'));
      await this.load();
    } catch (error) {
      const code = apiError(error);
      if (code !== 'sign_in') this.error.set(code);
      if (code === 'sign_in') this.account.set(null);
    } finally { this.loading.set(false); }
  }

  async signIn(event: Event, username: string, password: string) {
    event.preventDefault();
    await this.run(async () => {
      this.account.set(await api<Account>('/session', { username, password }));
      await this.load();
      queueMicrotask(() => document.querySelector<HTMLElement>('#main')?.focus());
    });
  }

  async signOut() {
    await this.run(async () => {
      await api('/session/end', {});
      location.assign(this.home);
    });
  }

  async filter(event: Event, search: string, state: string, category: string) {
    event.preventDefault();
    const params = new URLSearchParams();
    if (search.trim()) params.set('q', search.trim());
    if (state) params.set('state', state);
    if (category) params.set('type', category);
    this.currentFilter.set(params);
    history.replaceState(null, '', this.home + (params.size ? '?' + params : '') + '#queue');
    await this.refresh();
  }

  async refresh() { await this.run(() => this.load()); }

  async feed(scenario: string, replay: boolean) {
    await this.run(async () => {
      const previous = this.feedEvent();
      if (replay && !previous) return;
      const result = await api<FeedResponse>('/feed', replay && previous ? { event: previous.event } : { scenario });
      this.feedEvent.set(result);
      this.notice.set(result.replayed ? 'duplicate' : 'accepted');
      await this.load();
    });
  }

  async update(event: Event, row: ExceptionRow, action: 'assign' | 'resolve', note: string, assignee?: string) {
    event.preventDefault();
    await this.run(async () => {
      try {
        await api('/exceptions/' + row.id, { revision: row.revision, action, note, assignee });
      } catch (error) {
        if (apiError(error) === 'stale') await this.load();
        throw error;
      }
      this.notice.set(action === 'assign' ? 'assignedNotice' : 'resolvedNotice');
      await this.load();
    });
  }

  private async load() {
    if (this.caseId) this.detail.set(await api<Detail>('/exceptions/' + this.caseId));
    else this.board.set(await api<Board>('/desk?' + this.currentFilter()));
  }

  private async run(operation: () => Promise<void>) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try { await operation(); }
    catch (error) {
      const code = apiError(error);
      if (code === 'sign_in') this.account.set(null);
      this.error.set(code);
    } finally { this.busy.set(false); }
  }
}
