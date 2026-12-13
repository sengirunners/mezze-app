import { sharedLink } from "@t3tools/zm-client/deskUrl";

const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export const formatNumber = (value: number) => NUMBER.format(value);

export const withUnit = (value: number, unit: string | undefined) =>
  unit === undefined ? formatNumber(value) : `${formatNumber(value)} ${unit}`;

const DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const DATE_TIME = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export const formatDay = (iso: string) => DAY.format(Date.parse(iso));
export const formatDateTime = (iso: string) => DATE_TIME.format(Date.parse(iso));

/** Only a link the desk may show is ever a link: a shared value is another person's text. */
export const safeHref = (url: string) => sharedLink(url) ?? undefined;
