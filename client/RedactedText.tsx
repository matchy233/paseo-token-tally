import { createContext, useContext, useState, type ReactNode } from "react";
import { Platform, Text, type TextStyle } from "react-native";
import { redactedPlaceholder, sensitiveParts } from "./redaction.js";

const WEB = Platform.OS === "web";
const SHOWN: TextStyle = WEB ? { cursor: "pointer" } : {};
const HIDDEN: TextStyle = WEB ? { cursor: "pointer", filter: "blur(4px)", userSelect: "none" } : {};

const RedactionContext = createContext<boolean>(false);

export function RedactionProvider({
  masked,
  children,
}: {
  readonly masked: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return <RedactionContext.Provider value={masked}>{children}</RedactionContext.Provider>;
}

export function useMaskEmails(): boolean {
  return useContext(RedactionContext);
}

/** Inline, for use inside a <Text>. Masked only when email masking is enabled; press toggles reveal. */
export function RedactedText({ value }: { readonly value: string }): ReactNode {
  const masked = useMaskEmails();
  const [revealed, setRevealed] = useState(false);
  if (!masked) return value;
  return (
    <Text
      onPress={(event) => {
        event.stopPropagation?.();
        setRevealed((current) => !current);
      }}
      style={revealed ? SHOWN : HIDDEN}
    >
      {revealed ? value : redactedPlaceholder(value)}
    </Text>
  );
}

/** Inline, for use inside a <Text>. Renders plain text by default, or redacts emails when masking is enabled. */
export function SensitiveText({ text }: { readonly text: string }): ReactNode {
  const masked = useMaskEmails();
  if (!masked) return text;
  return sensitiveParts(text).map((part, index) =>
    part.sensitive ? <RedactedText key={`${index}:${part.text}`} value={part.text} /> : part.text,
  );
}
