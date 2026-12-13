import { readerHeader } from "@t3tools/zm-client/decisions";

/** Whose identity this Z3 answers as: it guards a Z3 hosted on someone else's machine. */
export function ZmReaderHeader(props: {
  reader: ReadonlyArray<string>;
  github: string | null | undefined;
  machine: string | undefined;
}) {
  const header = readerHeader(props);
  if (!header) return null;
  return (
    <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 px-1 text-sm" data-zm-reader>
      <span className="font-medium">{header.name}</span>
      {header.github ? <span className="text-muted-foreground/70">@{header.github}</span> : null}
      {header.machine ? <span className="text-muted-foreground">on {header.machine}</span> : null}
    </p>
  );
}
