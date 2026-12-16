// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/web/src/components/usage/UsagePriceOverrides.tsx (the table rows) and
// apps/web/src/components/ui/table.tsx, input.tsx (`size="compact"`), button.tsx (`icon-xs`).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { isPriceEdit, PRICE_FIELDS } from "./priceForm.js";
import {
  aliasCell,
  editAlias,
  editCell,
  editModel,
  fieldLabel,
  type PriceDraft,
  priceCell,
  rowActionLabel,
  type TableTarget,
  toggleRow,
} from "./priceTable.js";
import { useT } from "./messages.js";
import { ICON, MONO, RADIUS, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";


const MODEL: ViewStyle = { flexGrow: 0, flexShrink: 0, flexBasis: "22%" };
const ALIAS: ViewStyle = { flexGrow: 0, flexShrink: 0, flexBasis: "18%" };
const FIELD: ViewStyle = { flexGrow: 1, flexShrink: 1, flexBasis: 0 };
const ACTION: ViewStyle = { width: space(10) };
const CELL: ViewStyle = { padding: space(2), justifyContent: "center", minWidth: 0 };
const ROW: ViewStyle = { flexDirection: "row", alignItems: "stretch" };

export function TableHeader({
  theme,
  locked,
  onAdd,
}: {
  readonly theme: PluginTheme;
  readonly locked: boolean;
  readonly onAdd: () => void;
}) {
  const { t } = useT();
  const role = roles(theme);
  const head = (label: string, style: ViewStyle) => (
    <View key={label} style={[CELL, style, { height: space(10), paddingVertical: 0 }]}>
      <Text
        numberOfLines={1}
        style={{ color: role.foreground, ...TEXT.xs, fontWeight: WEIGHT.medium }}
      >
        {label}
      </Text>
    </View>
  );
  return (
    <View style={[ROW, { borderBottomWidth: 1, borderColor: role.border }]}>
      {head(t("prices.modelId"), MODEL)}
      {head(t("prices.mapTo"), ALIAS)}
      {PRICE_FIELDS.map((field) => head(fieldLabel(field.key, t), FIELD))}
      <View style={[CELL, ACTION, { paddingVertical: 0 }]}>
        <IconButton
          theme={theme}
          icon="Plus"
          label={t("prices.addModel")}
          disabled={locked}
          onPress={onAdd}
        />
      </View>
    </View>
  );
}

interface RowsProps {
  readonly theme: PluginTheme;
  readonly selected: readonly TableTarget[];
  readonly drafts: readonly PriceDraft[];
  readonly errors: ReadonlyMap<string, string>;
  readonly awaitingPrice: ReadonlySet<string>;
  readonly locked: boolean;
  readonly onChange: (drafts: readonly PriceDraft[]) => void;
}

export function PriceRows({
  rows,
  ...props
}: RowsProps & { readonly rows: readonly PriceDraft[] }) {
  return (
    <>
      {rows.map((row, index) => (
        <PriceRow key={row.id} {...props} row={row} last={index === rows.length - 1} />
      ))}
    </>
  );
}

function PriceRow({
  row,
  last,
  ...props
}: RowsProps & { readonly row: PriceDraft; readonly last: boolean }) {
  const { t } = useT();
  const { theme, drafts, locked, onChange } = props;
  const role = roles(theme);
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessible={false}
      focusable={false}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={[
        ROW,
        {
          borderBottomWidth: last ? 0 : 1,
          borderColor: role.border,
          backgroundColor: hovered ? role.hover : "transparent",
        },
      ]}
    >
      <ModelCell {...props} row={row} />
      {row.removed ? (
        <View style={[CELL, ALIAS, { flexGrow: 4 }]}>
          <Text style={{ color: role.muted, ...TEXT.xs }}>{t("prices.automatic")}</Text>
        </View>
      ) : (
        <RateCells {...props} row={row} />
      )}
      <View style={[CELL, ACTION]}>
        <IconButton
          theme={theme}
          icon={row.isNew ? "X" : "RotateCcw"}
          label={rowActionLabel(row, t)}
          disabled={locked}
          onPress={() => onChange(toggleRow(drafts, row))}
        />
      </View>
    </Pressable>
  );
}

function RateCells({ row, ...props }: RowsProps & { readonly row: PriceDraft }) {
  const { t } = useT();
  const { theme, selected, drafts, locked, onChange } = props;
  const cell = aliasCell(selected, row.model);
  const alias = (row.alias ?? cell.value).trim();
  const name = row.model || t("prices.newModel");
  return (
    <>
      <View style={[CELL, ALIAS]}>
        <CompactInput
          theme={theme}
          label={t("prices.mapNamed", { name })}
          value={row.alias ?? cell.value}
          placeholder={row.isNew ? t("prices.optional") : cell.placeholder}
          disabled={locked}
          onChange={(value) => onChange(editAlias(drafts, selected, row, value))}
        />
      </View>
      {alias !== "" ? (
        <View style={[CELL, FIELD, { flexGrow: 4 }]}>
          <Text style={{ color: roles(theme).muted, ...TEXT.xs }}>
            {t("prices.countedAs", { alias })}
          </Text>
        </View>
      ) : (
        <PriceCells {...props} row={row} name={name} />
      )}
    </>
  );
}

function ModelCell({
  theme,
  drafts,
  errors,
  awaitingPrice,
  locked,
  onChange,
  row,
}: RowsProps & { readonly row: PriceDraft }) {
  const { t } = useT();
  const role = roles(theme);
  const error = awaitingPrice.has(row.id) ? undefined : errors.get(row.id);
  return (
    <View style={[CELL, MODEL]}>
      {row.isNew ? (
        <CompactInput
          theme={theme}
          label={t("prices.newModelId")}
          value={row.model}
          placeholder={t("prices.modelId")}
          invalid={error !== undefined}
          autoFocus={row.model === ""}
          disabled={locked}
          onChange={(model) => onChange(editModel(drafts, row, model))}
        />
      ) : (
        <Text
          style={{
            color: row.removed ? role.muted : role.foreground,
            ...TEXT.xs,
            textDecorationLine: row.removed ? "line-through" : "none",
          }}
        >
          {row.model}
        </Text>
      )}
      {error !== undefined ? (
        <Text
          accessibilityRole="alert"
          style={{ color: role.destructive, ...TEXT.xs, marginTop: space(1) }}
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function PriceCells({
  theme,
  selected,
  drafts,
  locked,
  onChange,
  row,
  name,
}: RowsProps & { readonly row: PriceDraft; readonly name: string }) {
  const { t } = useT();
  return PRICE_FIELDS.map((field) => {
    const cell = priceCell(selected, row.model, field.key);
    const value = row.values[field.key] ?? (row.isNew ? "" : cell.value);
    const fresh = field.optional ? t("prices.inputRate") : "0.00";
    return (
      <View key={field.key} style={[CELL, FIELD]}>
        <CompactInput
          theme={theme}
          label={t("prices.rateFor", { field: fieldLabel(field.key, t), name })}
          value={value}
          placeholder={row.isNew ? fresh : cell.placeholder}
          mono
          disabled={locked}
          onChange={(next) => {
            if (isPriceEdit(value, next)) {
              onChange(editCell(drafts, selected, row, field.key, next));
            }
          }}
        />
      </View>
    );
  });
}

/** T3's `Input size="compact"`. */
function CompactInput({
  theme,
  label,
  value,
  placeholder,
  invalid = false,
  mono = false,
  autoFocus = false,
  disabled,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly value: string;
  readonly placeholder: string;
  readonly invalid?: boolean;
  readonly mono?: boolean;
  readonly autoFocus?: boolean;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const role = roles(theme);
  return (
    <TextInput
      accessibilityLabel={label}
      aria-invalid={invalid || undefined}
      value={value}
      placeholder={placeholder}
      placeholderTextColor={role.muted}
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="off"
      spellCheck={false}
      autoFocus={autoFocus}
      inputMode={mono ? "decimal" : "text"}
      editable={!disabled}
      onChangeText={onChange}
      style={{
        height: space(7),
        minWidth: 0,
        paddingHorizontal: space(2.5) - 1,
        borderRadius: RADIUS.md,
        borderWidth: 1,
        borderColor: invalid ? role.destructive : role.border,
        backgroundColor: role.background,
        color: role.foreground,
        ...TEXT.xs,
        lineHeight: space(7) - 2,
        opacity: disabled ? 0.64 : 1,
        ...(mono ? { fontFamily: MONO, fontVariant: TABULAR } : null),
      }}
    />
  );
}

/** T3's `Button size="icon-xs" variant="ghost"`. */
function IconButton({
  theme,
  icon,
  label,
  disabled,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly icon: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const role = roles(theme);
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={{
        width: space(6),
        height: space(6),
        alignItems: "center",
        justifyContent: "center",
        borderRadius: RADIUS.lg,
        backgroundColor: hovered && !disabled ? role.highlight : "transparent",
        opacity: disabled ? 0.64 : 1,
      }}
    >
      <Icon name={icon} size={ICON["3.5"]} color={role.muted} />
    </Pressable>
  );
}
