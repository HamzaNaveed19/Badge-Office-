import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { STATUS_LABEL, type BadgeStatus } from '@/lib/badge/schema';
import type { Tone } from '@/lib/orchestrator/state';

/** Small shared pieces. Decisions always show a word and a mark as well as a colour (NFR-17). */

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

const TONE: Record<Tone, { word: string; mark: string; cls: string }> = {
  cleared: { word: 'Cleared', mark: '✓', cls: 'bg-cleared-soft text-cleared border-cleared/30' },
  held: { word: 'Held', mark: '‖', cls: 'bg-held-soft text-held border-held/30' },
  masked: { word: 'Masked', mark: '◐', cls: 'bg-masked-soft text-masked border-masked/30' },
  denied: { word: 'Denied', mark: '✕', cls: 'bg-denied-soft text-denied border-denied/30' },
  error: { word: 'Error', mark: '!', cls: 'bg-sunk text-muted border-line' },
  info: { word: 'Noted', mark: '·', cls: 'bg-sunk text-muted border-line' },
};

export function DecisionTag({ tone, label }: { tone: Tone; label?: string }) {
  const t = TONE[tone];
  return (
    <span className={cx('inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-semibold', t.cls)}>
      <span aria-hidden="true">{t.mark}</span>
      {label ?? t.word}
    </span>
  );
}

export function toneText(tone: Tone | undefined): string {
  return tone === 'cleared' ? 'text-cleared' : tone === 'held' ? 'text-held' : tone === 'masked' ? 'text-masked' : tone === 'denied' ? 'text-denied' : 'text-muted';
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement>; variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md' | 'lg' };

export function Button({ variant = 'secondary', size = 'md', className, ...rest }: ButtonProps) {
  const variants = {
    primary: 'bg-accent text-white hover:bg-accent-strong border-accent',
    secondary: 'bg-card text-ink hover:bg-sunk border-line',
    ghost: 'bg-transparent text-accent hover:bg-accent-soft border-transparent',
    danger: 'bg-card text-denied hover:bg-denied-soft border-denied/40',
  };
  const sizes = { sm: 'px-2.5 py-1 text-sm', md: 'px-3.5 py-2 text-sm', lg: 'px-5 py-3 text-base' };
  return (
    <button
      type="button"
      {...rest}
      className={cx('inline-flex items-center justify-center gap-2 rounded-lg border font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50', variants[variant], sizes[size], className)}
    />
  );
}

export function Card({ children, className, as: Tag = 'div' }: { children: ReactNode; className?: string; as?: 'div' | 'section' | 'article' | 'aside' }) {
  return <Tag className={cx('card', className)}>{children}</Tag>;
}

export function SectionTitle({ children, hint, id }: { children: ReactNode; hint?: ReactNode; id?: string }) {
  return (
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h3 id={id} className="text-xs font-bold uppercase tracking-wider text-muted">{children}</h3>
      {hint ? <span className="text-xs text-muted">{hint}</span> : null}
    </div>
  );
}

const STATUS_CLS: Record<BadgeStatus, string> = {
  draft: 'text-muted',
  in_probation: 'text-masked',
  on_hold: 'text-held',
  issued: 'text-cleared',
  issued_with_conditions: 'text-cleared',
  not_certified: 'text-denied',
  review_required: 'text-held',
  expired: 'text-denied',
  revoked: 'text-denied',
};

export function StatusStamp({ status }: { status: BadgeStatus }) {
  return <span className={cx('stamp', STATUS_CLS[status])}>{STATUS_LABEL[status]}</span>;
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted">{label}</div>
      <div className={cx('font-display text-2xl font-semibold leading-tight', toneText(tone) === 'text-muted' ? 'text-ink' : toneText(tone))}>{value}</div>
      {sub ? <div className="text-xs text-muted">{sub}</div> : null}
    </div>
  );
}

export function Op({ children }: { children: ReactNode }) {
  return <code className="rounded bg-sunk px-1 py-0.5 font-mono text-[0.82em] text-ink">{children}</code>;
}

export function Notice({ tone = 'info', children, role }: { tone?: 'info' | 'warn' | 'error' | 'ok'; children: ReactNode; role?: 'status' | 'alert' }) {
  const cls = { info: 'bg-accent-soft border-accent/25 text-accent-strong', warn: 'bg-held-soft border-held/30 text-held', error: 'bg-denied-soft border-denied/30 text-denied', ok: 'bg-cleared-soft border-cleared/30 text-cleared' }[tone];
  return (
    <div role={role ?? 'status'} className={cx('rounded-lg border px-3 py-2 text-sm', cls)}>
      {children}
    </div>
  );
}

export const usd = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

export function shortDate(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function shortTime(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** Classes for a link that should look like a button. */
export function linkButton(primary = false, big = false): string {
  return cx('inline-flex items-center justify-center rounded-lg border font-semibold transition-colors', big ? 'px-5 py-3 text-base' : 'px-3.5 py-2 text-sm', primary ? 'border-accent bg-accent text-white hover:bg-accent-strong' : 'border-line bg-card text-ink hover:bg-sunk');
}
