import { useState, type ReactNode } from "react";
import { Platform, Text, type TextStyle } from "react-native";
import { redactedPlaceholder, sensitiveParts } from "./redaction.js";

const WEB = Platform.OS === "web";
const SHOWN: TextStyle = WEB ? { cursor: "pointer" } : {};
const HIDDEN: TextStyle = WEB ? { cursor: "pointer", filter: "blur(4px)", userSelect: "none" } : {};

/** Inline, for use inside a <Text>. One hidden value: a press shows it, the next press hides it. */
export function RedactedText({ value }: { readonly value: string }): ReactNode {
  const [revealed, setRevealed] = useState(false);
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

/** Inline, for use inside a <Text>. `text` with every email in it drawn by RedactedText. */
export function SensitiveText({ text }: { readonly text: string }): ReactNode {
  return sensitiveParts(text).map((part, index) =>
    part.sensitive ? <RedactedText key={`${index}:${part.text}`} value={part.text} /> : part.text,
  );
}
