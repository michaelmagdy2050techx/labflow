import { cloneElement, isValidElement, useId, type ButtonHTMLAttributes, type Ref, type InputHTMLAttributes, type ReactElement, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

/** Small, unstyled-by-default building blocks shared by every LabFlow surface. */

type Tone = "primary" | "quiet" | "danger";
const tones: Record<Tone, string> = {
  primary: "bg-cobalt text-white hover:bg-cobalt-ink disabled:bg-ink-3",
  quiet: "border border-line bg-paper text-ink hover:bg-bench disabled:text-ink-3",
  danger: "border border-crit/40 bg-paper text-crit hover:bg-crit-wash disabled:text-ink-3",
};

export function Button({ tone = "quiet", busy, children, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; busy?: boolean }) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || busy}
      aria-busy={busy || undefined}
      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md px-3.5 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed ${tones[tone]} ${className}`}
    >
      {busy && <span aria-hidden className="size-3 animate-spin rounded-full border-2 border-current border-e-transparent" />}
      {children}
    </button>
  );
}

const inputCls =
  "w-full rounded-md border border-line bg-paper px-3 py-2 text-[15px] text-ink placeholder:text-ink-3 aria-[invalid=true]:border-crit";

/** Label wraps the control; the hint or error is its description (aria-describedby), not part of its name. */
export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  const msgId = useId();
  const msg = error ?? hint;
  const control =
    msg && isValidElement(children) ? cloneElement(children as ReactElement<{ "aria-describedby"?: string }>, { "aria-describedby": msgId }) : children;
  return (
    <div>
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-ink-2">{label}</span>
        {control}
      </label>
      {msg && (
        <span id={msgId} className={`mt-1 block ${error ? "text-sm text-crit" : "text-xs text-ink-3"}`}>
          {msg}
        </span>
      )}
    </div>
  );
}

export function Input({ invalid, ltr, className = "", ...rest }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean; ltr?: boolean; ref?: Ref<HTMLInputElement> }) {
  return <input {...rest} dir={ltr ? "ltr" : rest.dir} aria-invalid={invalid || undefined} className={`${inputCls} ${ltr ? "text-left" : ""} ${className}`} />;
}

export function Textarea({ className = "", ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={`${inputCls} min-h-20 ${className}`} />;
}

export function Select({ className = "", ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...rest} className={`${inputCls} ${className}`} />;
}

export function Notice({ tone = "crit", children }: { tone?: "crit" | "ok" | "warn"; children: ReactNode }) {
  const cls = { crit: "bg-crit-wash text-crit", ok: "bg-ok-wash text-ok", warn: "bg-warn-wash text-warn" }[tone];
  return (
    <p role={tone === "crit" ? "alert" : "status"} className={`rounded-md px-3 py-2 text-sm ${cls}`}>
      {children}
    </p>
  );
}

export function Panel({ title, actions, children, className = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg border border-line bg-paper ${className}`}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
          {title && <h2 className="font-semibold">{title}</h2>}
          {actions && <div className="ms-auto flex flex-wrap gap-2">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Ltr({ children }: { children: ReactNode }) {
  return <bdi dir="ltr">{children}</bdi>;
}
