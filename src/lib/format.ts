import {
  bpsToPercent,
  formatBalance,
  formatStroops,
  formatStroopsExact,
} from "@/domain/money";

/** Shortens a Stellar address or hash for display: GABC…WXYZ. */
export function shortenAddress(value: string, front = 4, back = 4): string {
  if (!value) return "";
  if (value.length <= front + back + 1) return value;
  return `${value.slice(0, front)}…${value.slice(-back)}`;
}

export function shortenHash(hash: string): string {
  return shortenAddress(hash, 8, 8);
}

/**
 * True when a displayed value is a Stellar account/contract address, either in
 * full (G…/C… 56 chars) or already shortened with an ellipsis. Used to decide
 * between monospace address rendering and plain label rendering.
 */
export function looksLikeStellarAddress(value: string): boolean {
  return /^[GC][A-Z2-7]{55}$/.test(value) || /^[GC][A-Z2-7]{2,}…[A-Z2-7]{2,}$/.test(value);
}

export function formatAmount(
  stroops: string | null | undefined,
  options: { minimumFractionDigits?: number; maximumFractionDigits?: number } = {},
): string {
  if (!stroops) return "0.00";
  try {
    return formatStroops(BigInt(stroops), options);
  } catch {
    return "0.00";
  }
}

/** Balance display: two decimals, keeping tiny non-zero balances visible. */
export function formatBalanceAmount(stroops: string | null | undefined): string {
  if (!stroops) return "0.00";
  try {
    return formatBalance(BigInt(stroops));
  } catch {
    return "0.00";
  }
}

export function formatExactAmount(stroops: string | null | undefined): string {
  if (!stroops) return "0";
  try {
    return formatStroopsExact(BigInt(stroops));
  } catch {
    return "0";
  }
}

export function formatBpsPercent(bps: number): string {
  return `${bpsToPercent(bps)}%`;
}

const DATE_TIME_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "UTC",
});

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return `${DATE_TIME_FORMAT.format(date)} UTC`;
}

export function humanizeStatus(status: string): string {
  return status
    .toLowerCase()
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function describeHours(startHour: number, endHour: number): string {
  if (startHour === 0 && endHour === 24) return "24 hours (UTC)";
  const fmt = (hour: number) => `${hour.toString().padStart(2, "0")}:00`;
  if (startHour < endHour) return `${fmt(startHour)}–${fmt(endHour)} UTC`;
  return `${fmt(startHour)}–${fmt(endHour)} UTC (overnight)`;
}

export function describeActivityType(type: string): string {
  switch (type) {
    case "TREASURY_CREATED":
      return "Treasury created";
    case "DEPOSIT":
      return "Deposit";
    case "WITHDRAWAL":
      return "Withdrawal";
    case "PAYMENT":
      return "Payment";
    case "POLICY_UPDATED":
      return "Policy updated";
    case "TREASURY_PAUSED":
      return "Treasury paused";
    case "TREASURY_UNPAUSED":
      return "Treasury resumed";
    case "AGENT_UPDATED":
      return "Agent mandate updated";
    case "AGENT_REVOKED":
      return "Agent revoked";
    case "ALLOCATION_RULES_UPDATED":
      return "Allocation rules updated";
    case "ALLOCATION_RULES_CLEARED":
      return "Allocation rules cleared";
    case "ALLOCATION_EXECUTED":
      return "Allocation executed";
    case "STATE_RENEWED":
      return "Contract state renewed";
    default:
      return humanizeStatus(type);
  }
}
