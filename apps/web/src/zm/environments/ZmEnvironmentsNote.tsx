import { ITEM_ROW_CLASSNAME } from "~/components/settings/itemRows";
import { cn } from "~/lib/utils";

/** One plain line at the top of each Settings > Environments section, saying what its rows are. */
export function ZmEnvironmentsNote(
  props:
    | { readonly section: "this-app" | "environments" | "zm-machines" }
    | { readonly section: "linked"; readonly host: string | null },
) {
  const text =
    props.section === "linked"
      ? `Machines that agents on ${props.host ?? "this environment"} may start and drive threads on. Each environment keeps its own links.`
      : props.section === "this-app"
        ? "The Mezze server built into this app, running agents on this computer."
        : props.section === "environments"
          ? "Mezze servers this app opens threads on, here or on other machines."
          : "zm machines without a Mezze saved here, and what each needs.";
  return <p className={cn(ITEM_ROW_CLASSNAME, "py-2.5 text-muted-foreground text-xs")}>{text}</p>;
}
