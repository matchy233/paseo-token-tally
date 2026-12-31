import type { ReactNode } from "react";

/** Stands in for Paseo's own UI parts, which only its app provides. */
interface Holder {
  readonly children?: ReactNode;
}

export const Icon = ({ icon }: { readonly icon?: { readonly svg: string } }) =>
  icon ? <span data-testid="svg" data-svg={icon.svg} /> : null;

export const Modal = Object.assign(
  ({ open, title, children }: Holder & { readonly open?: boolean; readonly title?: string }) =>
    open ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
  {
    Content: ({ scrollable, children }: Holder & { readonly scrollable?: boolean }) => (
      <div data-scrollable={scrollable}>{children}</div>
    ),
  },
);

export const ScrollView = ({
  keyboardShouldPersistTaps,
  children,
}: Holder & { readonly keyboardShouldPersistTaps?: string }) => (
  <div data-taps={keyboardShouldPersistTaps}>{children}</div>
);

export const SettingsSection = ({ children }: Holder) => <section>{children}</section>;
export const SettingsCard = SettingsSection;

export const SettingsRow = ({
  label,
  hint,
  error,
  children,
}: Holder & {
  readonly label: string;
  readonly hint?: string;
  readonly error?: string | null;
}) => (
  <div>
    {label}
    <span>{hint}</span>
    <span>{error}</span>
    {children}
  </div>
);

export const SettingsSwitch = ({
  label,
  error,
  value,
  disabled,
  onValueChange,
}: {
  readonly label: string;
  readonly error?: string | null;
  readonly value: boolean;
  readonly disabled?: boolean;
  readonly onValueChange: (value: boolean) => void;
}) => (
  <SettingsRow label="" error={error}>
    <button
      role="switch"
      aria-label={label}
      aria-checked={value}
      disabled={disabled}
      onClick={() => onValueChange(!value)}
    />
  </SettingsRow>
);

export const SidebarRow = () => null;

export const TextInput = ({
  accessibilityLabel,
  value = "",
  underlineColorAndroid,
  style,
  onChangeText,
}: {
  readonly accessibilityLabel?: string;
  readonly value?: string;
  readonly underlineColorAndroid?: string;
  readonly style?: object;
  readonly onChangeText?: (value: string) => void;
}) => (
  <input
    aria-label={accessibilityLabel}
    value={value}
    data-underline={underlineColorAndroid}
    data-style={JSON.stringify(style)}
    onChange={(event) => onChangeText?.(event.target.value)}
  />
);

export const useToast = () => ({ show() {}, error() {} });
