// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/web/src/components/usage/UsagePriceOverrides.tsx (the table rows) and
// apps/web/src/components/ui/table.tsx, input.tsx (`size="compact"`), button.tsx (`icon-xs`).
import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { ComponentProps } from "react";
import { Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import type { PriceSettings } from "../shared/priceSettings.js";
import { IconButton } from "./IconButton.js";
import {
  entryOf,
  isPriceEdit,
  PRICE_FIELDS,
  type PriceDraft,
  priceText,
  withAlias,
  withPrice,
} from "./priceTable.js";
import { MONO, RADIUS, roles, space, TABULAR, TEXT } from "./scale.js";
import { DISABLED_OPACITY, font } from "./style.js";
import { singleLineInputStyle, useHover } from "./ui.js";

const CELL: ViewStyle = { padding: space(2), justifyContent: "center" };
const MODEL: ViewStyle = { ...CELL, flexBasis: "22%" };
const ALIAS: ViewStyle = { ...CELL, flexBasis: "18%" };
const FIELD: ViewStyle = { ...CELL, flexGrow: 1, flexShrink: 1, flexBasis: 0 };
const ACTION: ViewStyle = { ...CELL, width: space(10) };

/** T3's `min-w-180`. */
export const TABLE_MIN_WIDTH = 720;

/** T3's `Input size="compact"`. */
function CompactInput({
  theme,
  label,
  invalid = false,
  mono = false,
  locked,
  ...input
}: Pick<
  ComponentProps<typeof TextInput>,
  "value" | "placeholder" | "autoFocus" | "onChangeText"
> & {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly invalid?: boolean;
  readonly mono?: boolean;
  readonly locked: boolean;
}) {
  const role = roles(theme);
  return (
    <TextInput
      {...input}
      accessibilityLabel={label}
      aria-invalid={invalid || undefined}
      placeholderTextColor={role.muted}
      underlineColorAndroid="transparent"
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="off"
      spellCheck={false}
      inputMode={mono ? "decimal" : "text"}
      editable={!locked}
      style={{
        height: space(7.5),
        minWidth: 0,
        paddingHorizontal: space(2.5) - 1,
        borderRadius: RADIUS.md,
        borderWidth: 1,
        borderColor: invalid ? role.destructive : role.border,
        backgroundColor: role.background,
        color: role.foreground,
        ...singleLineInputStyle(TEXT.xs.fontSize, space(7)),
        opacity: locked ? DISABLED_OPACITY : 1,
        ...(mono && { fontFamily: MONO, fontVariant: TABULAR }),
      }}
    />
  );
}

interface TableProps {
  readonly theme: PluginTheme;
  /** What the selected machine holds. */
  readonly saved: PriceSettings | null;
  readonly locked: boolean;
  readonly onEdit: (row: PriceDraft) => void;
  /** Takes a new row out again. */
  readonly onRemove: (row: PriceDraft) => void;
}

function PriceRow({
  theme,
  row,
  saved,
  error,
  last,
  locked,
  onEdit,
  onRemove,
}: TableProps & {
  readonly row: PriceDraft;
  readonly error: string | undefined;
  readonly last: boolean;
}) {
  const role = roles(theme);
  const [hovered, hover] = useHover();
  const { model, isNew, removed, values } = row;
  const price = saved ? entryOf(saved.priceOverrides, model) : undefined;
  const savedAlias = (saved && entryOf(saved.modelAliases, model)) ?? "";
  const aliasText = row.alias ?? savedAlias;
  const alias = aliasText.trim();
  const name = model || "new model";
  const input = { theme, locked };
  const note = (text: string, style: ViewStyle) => (
    <View style={[style, { flexGrow: 4 }]}>
      <Text style={font(role.muted, "xs")}>{text}</Text>
    </View>
  );
  const prices = () =>
    PRICE_FIELDS.map(({ key, label, optional }) => {
      const stored = priceText(price, key);
      const value = values[key] ?? (isNew ? "" : stored);
      return (
        <View key={key} style={FIELD}>
          <CompactInput
            {...input}
            mono
            label={`${label} price for ${name}`}
            value={value}
            placeholder={!isNew && !price ? "Automatic" : optional ? "Input rate" : "0.00"}
            onChangeText={(next) => {
              if (isPriceEdit(value, next)) onEdit(withPrice(row, key, next, stored));
            }}
          />
        </View>
      );
    });
  return (
    <Pressable
      accessible={false}
      focusable={false}
      {...hover}
      style={{
        flexDirection: "row",
        borderBottomWidth: last ? 0 : 1,
        borderColor: role.border,
        backgroundColor: hovered ? role.hover : "transparent",
      }}
    >
      <View style={MODEL}>
        {isNew ? (
          <CompactInput
            {...input}
            label="New model ID"
            value={model}
            placeholder="Model ID"
            invalid={Boolean(error)}
            autoFocus={model === ""}
            onChangeText={(next) => onEdit({ ...row, model: next })}
          />
        ) : (
          <Text
            style={font(removed ? role.muted : role.foreground, "xs", undefined, {
              textDecorationLine: removed ? "line-through" : "none",
            })}
          >
            {model}
          </Text>
        )}
        {error ? (
          <Text
            accessibilityRole="alert"
            style={font(role.destructive, "xs", undefined, { marginTop: space(1) })}
          >
            {error}
          </Text>
        ) : null}
      </View>
      {removed ? (
        note("Automatic pricing after saving", ALIAS)
      ) : (
        <>
          <View style={ALIAS}>
            <CompactInput
              {...input}
              label={`Map ${name} to model`}
              value={aliasText}
              placeholder={isNew ? "Optional" : "None"}
              onChangeText={(next) => onEdit(withAlias(row, next, savedAlias))}
            />
          </View>
          {alias === "" ? prices() : note(`Counted as ${alias}`, FIELD)}
        </>
      )}
      <View style={ACTION}>
        <IconButton
          theme={theme}
          icon={isNew ? "X" : "RotateCcw"}
          label={
            removed
              ? `Undo reset for ${model}`
              : isNew
                ? "Remove new model"
                : `Reset price for ${model} to automatic`
          }
          disabled={locked}
          onPress={() => (isNew ? onRemove(row) : onEdit({ ...row, removed: !removed }))}
        />
      </View>
    </Pressable>
  );
}

/** T3's table: as wide as its frame, never under its minimum; narrower frames scroll. */
export function PriceTable({
  rows,
  errors,
  onAdd,
  ...props
}: TableProps & {
  readonly rows: readonly PriceDraft[];
  readonly errors: ReadonlyMap<string, string>;
  readonly onAdd: () => void;
}) {
  const { theme, saved, locked } = props;
  const role = roles(theme);
  const heads: readonly (readonly [string, ViewStyle])[] = [
    ["Model ID", MODEL],
    ["Map to", ALIAS],
    ...PRICE_FIELDS.map(({ label }) => [label, FIELD] as const),
  ];
  return (
    <>
      <View
        style={{
          overflow: "hidden",
          borderRadius: RADIUS.lg,
          borderWidth: 1,
          borderColor: role.border,
        }}
      >
        <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }}>
          <View style={{ flexGrow: 1, width: 0, minWidth: TABLE_MIN_WIDTH }}>
            <View style={{ flexDirection: "row", borderBottomWidth: 1, borderColor: role.border }}>
              {heads.map(([label, style]) => (
                <View key={label} style={[style, { height: space(10), paddingVertical: 0 }]}>
                  <Text numberOfLines={1} style={font(role.foreground, "xs", "medium")}>
                    {label}
                  </Text>
                </View>
              ))}
              <View style={[ACTION, { paddingVertical: 0 }]}>
                <IconButton
                  theme={theme}
                  icon="Plus"
                  label="Add model price"
                  disabled={locked}
                  onPress={onAdd}
                />
              </View>
            </View>
            {rows.length === 0 ? (
              <Text
                style={font(role.muted, "xs", undefined, {
                  textAlign: "center",
                  paddingVertical: space(6),
                })}
              >
                {saved
                  ? "No custom prices or mappings. Add a row to set one."
                  : "Some machine prices are unavailable."}
              </Text>
            ) : null}
            {rows.map((draft, index) => (
              <PriceRow
                {...props}
                key={draft.id}
                row={draft}
                error={errors.get(draft.id)}
                last={index === rows.length - 1}
              />
            ))}
          </View>
        </ScrollView>
      </View>
      <Text style={font(role.muted, "xs")}>
        Blank cache rates use the input price. Enter 0 for free tokens. A mapped model’s usage
        counts as the model it maps to.
      </Text>
    </>
  );
}
