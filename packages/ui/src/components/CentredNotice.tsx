import type {ReactNode} from 'react';

/** What stands in the middle of the page area when there is no page to show there. */
export default function CentredNotice({icon, title, text, detail, children}: {icon: ReactNode; title: string; text: string; detail?: string | null; children?: ReactNode}) {
  return (
    <section role="status" className="flex h-full min-h-0 w-full items-center justify-center overflow-y-auto px-6 py-20">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">{icon}</div>
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">{text}</p>
          {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
        </div>
        {children}
      </div>
    </section>
  );
}
