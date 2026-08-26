import React from 'react';
import { Linking, Text, type StyleProp, type TextStyle } from 'react-native';

const URL_RE = /((?:https?:\/\/|www\.)[^\s<>"']+)/gi;

function trimUrl(raw: string): { core: string; trailing: string } {
  const core = raw.replace(/[),.;:!?]+$/g, '');
  return { core, trailing: raw.slice(core.length) };
}

function hrefFor(core: string): string {
  if (/^www\./i.test(core)) return `https://${core}`;
  return core;
}

export function splitLinkedText(text: string): { text: string; url?: string }[] {
  const value = String(text || '');
  const parts: { text: string; url?: string }[] = [];
  const re = new RegExp(URL_RE.source, 'gi');
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(value))) {
    if (match.index > last) parts.push({ text: value.slice(last, match.index) });
    const { core, trailing } = trimUrl(match[0]);
    if (core) parts.push({ text: core, url: hrefFor(core) });
    if (trailing) parts.push({ text: trailing });
    last = match.index + match[0].length;
  }
  if (last < value.length) parts.push({ text: value.slice(last) });
  return parts.length ? parts : [{ text: value }];
}

export function LinkedText({
  value,
  style,
  linkStyle,
  linksEnabled = true,
}: {
  value: string;
  style?: StyleProp<TextStyle>;
  linkStyle?: StyleProp<TextStyle>;
  linksEnabled?: boolean;
}) {
  const parts = splitLinkedText(value);
  return (
    <Text style={style}>
      {parts.map((part, i) =>
        part.url ? (
          <Text
            key={i}
            style={linkStyle}
            onPress={
              linksEnabled
                ? () => {
                    void Linking.openURL(part.url!).catch(() => {});
                  }
                : undefined
            }
            suppressHighlighting={!linksEnabled}>
            {part.text}
          </Text>
        ) : (
          <Text key={i}>{part.text}</Text>
        )
      )}
    </Text>
  );
}
