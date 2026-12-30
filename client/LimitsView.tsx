// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageLimitsPooled.tsx and UsageLimits.tsx (pooled limit cards).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, type ReactNode, useMemo } from "react";
import { Text, View } from "react-native";
import type { QuotaProvider } from "../shared/contracts/quota.js";
import { formatShortTime } from "./format.js";
import { IconButton } from "./IconButton.js";
import type { LimitBalance, LimitProblem } from "./limitAccounts.js";
import { limitsModel } from "./limitCards.js";
import {
  displayLimitWindows,
  type LimitAccount,
  type LimitBalanceEntry,
  type LimitDisplayMode,
  type LimitLogin,
  type LimitPool,
} from "./limits.js";
import type { LimitsReading } from "./limitsReader.js";
import { formatBalanceSummary, formatResetsIn } from "./limitsCopy.js";
import { LimitWindowCard } from "./LimitWindowCard.js";
import type { LimitLook } from "./PoolBar.js";
import { knownProvider, ProviderMark, providerColors } from "./providers.js";
import { SensitiveText } from "./RedactedText.js";
import { GAP, ICON, RADIUS, roles, space, TABULAR, TEXT } from "./scale.js";
import { SegmentPopoverRoot } from "./SegmentPopover.js";
import { figures, font, row } from "./style.js";
import { cardSurface } from "./surfaces.js";
import { CENTERED_STATE, textStyles } from "./ui.js";
import type { LimitsData } from "./useLimitsData.js";

/** The mark Paseo's Usage card shows on a report it could not read. */
const STATUS: Partial<Record<LimitProblem["status"], string>> = {
  error: "Error",
  unavailable: "Unavailable",
  not_fetched: "Not checked",
};

/** A provider's card, or one login's: its name, what is wrong with it, and a button to reread it. */
function LimitCard({
  theme,
  login,
  status,
  refresh,
  children,
}: {
  readonly theme: PluginTheme;
  readonly login: Omit<LimitLogin, "key">;
  readonly status?: LimitProblem["status"];
  readonly refresh: LimitsData["accountRefresh"];
  readonly children: ReactNode;
}) {
  const role = roles(theme);
  const { driver, displayName, providerLabel, reportId } = login;
  const mark = status && STATUS[status];
  return (
    <View style={[cardSurface(role, "outer"), { gap: GAP.group }]}>
      <View accessibilityRole="header" style={row(GAP.related)}>
        <View style={{ ...CENTERED_STATE, width: 20, height: 20 }}>
          <ProviderMark provider={knownProvider(driver)} size={ICON["4"]} theme={theme} />
        </View>
        <Text style={font(role.foreground, "sm", "medium", { flexShrink: 1, minWidth: 0 })}>
          <SensitiveText text={displayName} />
        </Text>
        <View style={row(GAP.group, { marginLeft: "auto" })}>
          {mark ? (
            <View style={row(GAP.inline)}>
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: RADIUS.sm,
                  backgroundColor: status === "error" ? role.destructive : role.muted,
                }}
              />
              <Text style={font(role.muted, "xs")}>{mark}</Text>
            </View>
          ) : null}
          {reportId === undefined ? null : (
            <IconButton
              theme={theme}
              variant="account"
              icon="RefreshCw"
              label={`Refresh ${providerLabel}`}
              busy={refresh.pending === reportId}
              disabled={refresh.busy}
              onPress={() => refresh.run(reportId)}
            />
          )}
        </View>
      </View>
      {children}
    </View>
  );
}

/** Paseo's warning alert: amber border, icon and text. */
function WarningBox({
  theme,
  messages,
}: {
  readonly theme: PluginTheme;
  readonly messages: readonly string[];
}) {
  const { warning } = roles(theme);
  return (
    <View
      accessibilityRole="alert"
      style={{
        flexDirection: "row",
        gap: GAP.related,
        padding: space(3),
        borderRadius: RADIUS.lg,
        borderWidth: 1,
        borderColor: warning,
      }}
    >
      <Icon name="TriangleAlert" size={ICON["4"]} color={warning} />
      <View style={{ flex: 1, gap: GAP.inline }}>
        {messages.map((message) => (
          <Text key={message} style={font(warning, "sm")}>
            <SensitiveText text={message} />
          </Text>
        ))}
      </View>
    </View>
  );
}

function toneColor(theme: PluginTheme, tone: LimitBalanceEntry["tone"]) {
  const { destructive, warning } = roles(theme);
  return tone === "danger" ? destructive : tone === "warning" ? warning : undefined;
}

function Balance({
  theme,
  color,
  now,
  balance,
  account,
}: Omit<LimitLook, "displayMode"> & {
  readonly balance: LimitBalanceEntry;
  /** Named when other accounts have balances too. */
  readonly account: string | undefined;
}) {
  const role = roles(theme);
  const { primary, secondary, usedFraction } = formatBalanceSummary(balance);
  const alarm = toneColor(theme, balance.tone);
  const note = [secondary, formatResetsIn(balance.resetsAt, now)].filter(Boolean).join(" · ");
  return (
    <View style={{ gap: GAP.inline }}>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "baseline",
          justifyContent: "space-between",
          columnGap: GAP.section,
          rowGap: GAP.inline,
        }}
      >
        <View style={row(GAP.inline, { flexShrink: 1 })}>
          <Text numberOfLines={1} style={font(role.muted, "sm", undefined, { flexShrink: 1 })}>
            {balance.label}
          </Text>
          {account ? (
            <Text numberOfLines={1} style={font(role.muted, "xs", undefined, { flexShrink: 1 })}>
              · <SensitiveText text={account} />
            </Text>
          ) : null}
        </View>
        <Text style={figures(alarm ?? role.foreground, "sm", "semibold")}>{primary}</Text>
      </View>
      {usedFraction === null ? null : (
        <View
          accessibilityRole="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(usedFraction * 100)}
          style={{
            height: 4,
            borderRadius: RADIUS.xs,
            backgroundColor: role.track,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              height: "100%",
              width: `${Math.round(usedFraction * 1000) / 10}%`,
              borderRadius: RADIUS.xs,
              backgroundColor: alarm ?? color,
              opacity: alarm ? 0.9 : 0.65,
            }}
          />
        </View>
      )}
      {note ? <Text style={figures(role.muted, "xs")}>{note}</Text> : null}
    </View>
  );
}

function Balances({
  title,
  accounts,
  ...look
}: Omit<LimitLook, "displayMode"> & {
  readonly title?: string;
  readonly accounts: readonly Pick<LimitAccount, "key" | "displayName" | "balances">[];
}) {
  const { theme } = look;
  const holders = accounts.filter(({ balances }) => balances?.length);
  if (holders.length === 0) return null;
  return (
    <View style={[cardSurface(roles(theme), "inner"), { gap: GAP.group }]}>
      {title ? <Text style={textStyles(theme).sectionTitle}>{title}</Text> : null}
      {holders.flatMap(({ key, displayName, balances = [] }) =>
        balances.map((balance) => (
          <Balance
            {...look}
            key={`${key}:${balance.id}`}
            balance={balance}
            account={holders.length > 1 ? displayName : undefined}
          />
        )),
      )}
    </View>
  );
}

function driverColor(theme: PluginTheme, driver: string) {
  const provider = knownProvider(driver);
  return provider ? providerColors(theme)[provider] : roles(theme).foreground;
}

const PoolCard = memo(function PoolCard({
  theme,
  compact,
  pool,
  now,
  displayMode,
  history,
  refresh,
}: Omit<LimitLook, "color"> & {
  readonly compact: boolean;
  readonly pool: LimitPool;
  readonly history: LimitsData["history"];
  readonly refresh: LimitsData["accountRefresh"];
}) {
  const { driver, label, accounts } = pool;
  // Accounts of a shared card are refreshed from their segment; here they only show progress.
  const read =
    accounts.length > 1
      ? accounts.find(({ reportId }) => reportId === refresh.pending)
      : accounts[0];
  const look = { theme, color: driverColor(theme, driver), now };
  return (
    <LimitCard
      theme={theme}
      login={{ driver, displayName: label, providerLabel: label, reportId: read?.reportId }}
      refresh={refresh}
    >
      {displayLimitWindows(pool).map((window) => (
        <LimitWindowCard
          {...look}
          key={`${window.kind}:${window.id}`}
          displayMode={displayMode}
          compact={compact}
          pool={pool}
          window={window}
          history={history}
        />
      ))}
      <Balances {...look} title="Balances" accounts={accounts} />
    </LimitCard>
  );
});

function Details({
  theme,
  details,
}: {
  readonly theme: PluginTheme;
  readonly details: LimitBalance["details"];
}) {
  const role = roles(theme);
  return (
    <View
      style={[
        cardSurface(role, "inner"),
        { flexDirection: "row", flexWrap: "wrap", columnGap: GAP.spacious, rowGap: GAP.group },
      ]}
    >
      {details.map(({ id, label, value, tone }) => (
        <View key={id} style={{ gap: GAP.inline }}>
          <Text style={font(role.muted, "sm")}>{label}</Text>
          <Text
            style={figures(
              tone === "danger" ? role.destructive : role.foreground,
              "3xl",
              "semibold",
            )}
          >
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function LimitsView({
  theme,
  compact,
  reading: { providers, now },
  limits: { credits, logins, antigravityLogins, history, accountRefresh, redeemed },
  machine,
  visible,
  displayMode,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly reading: LimitsReading;
  readonly limits: Pick<
    LimitsData,
    "credits" | "logins" | "antigravityLogins" | "history" | "accountRefresh" | "redeemed"
  >;
  /** The host the limits were read on. */
  readonly machine: string;
  readonly visible: ReadonlySet<QuotaProvider>;
  readonly displayMode: LimitDisplayMode;
}) {
  const { pools, balances, problems, notices, readAt } = useMemo(
    () => limitsModel(providers, visible, now, credits, logins, antigravityLogins, machine),
    [providers, visible, now, credits, logins, antigravityLogins, machine],
  );
  const text = textStyles(theme);
  const cards = pools.length + balances.length + problems.length;
  return (
    <SegmentPopoverRoot
      theme={theme}
      now={now}
      displayMode={displayMode}
      refresh={accountRefresh}
      onRedeemed={redeemed}
    >
      <View style={{ gap: GAP.section }}>
        {readAt !== null && cards > 0 ? (
          <Text style={[text.label, { minHeight: TEXT.xs.lineHeight, fontVariant: TABULAR }]}>
            {`Read at ${formatShortTime(readAt)}`}
          </Text>
        ) : null}
        {cards + notices.length === 0 ? (
          <Text style={text.muted}>No provider reports subscription limits.</Text>
        ) : null}
        {pools.map((pool) => (
          <PoolCard
            key={pool.driver}
            theme={theme}
            compact={compact}
            pool={pool}
            now={now}
            displayMode={displayMode}
            history={history}
            refresh={accountRefresh}
          />
        ))}
        {balances.map((balance) => (
          <LimitCard key={balance.key} theme={theme} login={balance} refresh={accountRefresh}>
            <Balances
              theme={theme}
              color={driverColor(theme, balance.driver)}
              now={now}
              accounts={[balance]}
            />
            {balance.details.length > 0 ? (
              <Details theme={theme} details={balance.details} />
            ) : null}
          </LimitCard>
        ))}
        {problems.map((problem) => (
          <LimitCard
            key={problem.key}
            theme={theme}
            login={problem}
            status={problem.status}
            refresh={accountRefresh}
          >
            <WarningBox theme={theme} messages={[problem.message]} />
          </LimitCard>
        ))}
        {notices.length > 0 ? <WarningBox theme={theme} messages={notices} /> : null}
      </View>
    </SegmentPopoverRoot>
  );
}
