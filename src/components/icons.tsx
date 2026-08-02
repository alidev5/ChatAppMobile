import React from 'react';
import { View } from 'react-native';

/**
 * Minimal geometric icons drawn with plain Views so we don't need
 * an icon-font or SVG native dependency.
 */

type IconProps = { color: string; size?: number };

export function SearchIcon({ color, size = 22 }: IconProps) {
  const s = size;
  return (
    <View style={{ width: s, height: s }}>
      <View
        style={{
          width: s * 0.62,
          height: s * 0.62,
          borderRadius: s * 0.31,
          borderWidth: s * 0.1,
          borderColor: color,
          position: 'absolute',
          top: s * 0.05,
          left: s * 0.05,
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: s * 0.34,
          height: s * 0.1,
          borderRadius: s * 0.05,
          backgroundColor: color,
          bottom: s * 0.08,
          right: s * 0.02,
          transform: [{ rotate: '45deg' }],
        }}
      />
    </View>
  );
}

export function ChatIcon({ color, size = 22 }: IconProps) {
  const s = size;
  return (
    <View style={{ width: s, height: s }}>
      <View
        style={{
          width: s * 0.9,
          height: s * 0.72,
          borderRadius: s * 0.24,
          borderWidth: s * 0.09,
          borderColor: color,
          position: 'absolute',
          top: s * 0.04,
          left: s * 0.05,
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: s * 0.22,
          height: s * 0.22,
          backgroundColor: color,
          bottom: s * 0.04,
          left: s * 0.18,
          transform: [{ rotate: '45deg' }],
        }}
      />
    </View>
  );
}

export function PeopleIcon({ color, size = 22 }: IconProps) {
  const s = size;
  const head = (left: number, top: number, scale: number) => (
    <View
      style={{
        position: 'absolute',
        width: s * 0.32 * scale,
        height: s * 0.32 * scale,
        borderRadius: s * 0.16 * scale,
        borderWidth: s * 0.08,
        borderColor: color,
        left,
        top,
      }}
    />
  );
  const body = (left: number, width: number) => (
    <View
      style={{
        position: 'absolute',
        width,
        height: s * 0.3,
        borderTopLeftRadius: width / 2,
        borderTopRightRadius: width / 2,
        borderWidth: s * 0.08,
        borderBottomWidth: 0,
        borderColor: color,
        bottom: 0,
        left,
      }}
    />
  );
  return (
    <View style={{ width: s, height: s }}>
      {head(s * 0.08, s * 0.06, 1)}
      {head(s * 0.52, s * 0.1, 0.95)}
      {body(s * 0.02, s * 0.5)}
      {body(s * 0.5, s * 0.46)}
    </View>
  );
}

export function SendIcon({ color, size = 20 }: IconProps) {
  const s = size;
  return (
    <View style={{ width: s, height: s, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: 0,
          height: 0,
          borderTopWidth: s * 0.32,
          borderBottomWidth: s * 0.32,
          borderLeftWidth: s * 0.55,
          borderTopColor: 'transparent',
          borderBottomColor: 'transparent',
          borderLeftColor: color,
          marginLeft: s * 0.1,
        }}
      />
    </View>
  );
}

export function ChevronLeftIcon({ color, size = 22 }: IconProps) {
  const s = size;
  return (
    <View style={{ width: s, height: s, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: s * 0.45,
          height: s * 0.45,
          borderLeftWidth: s * 0.11,
          borderBottomWidth: s * 0.11,
          borderColor: color,
          transform: [{ rotate: '45deg' }, { translateX: s * 0.06 }],
        }}
      />
    </View>
  );
}

export function MoreIcon({ color, size = 20 }: IconProps) {
  const s = size;
  const dot = (top: number) => (
    <View
      style={{
        position: 'absolute',
        width: s * 0.16,
        height: s * 0.16,
        borderRadius: s * 0.08,
        backgroundColor: color,
        top,
        left: s * 0.42,
      }}
    />
  );
  return (
    <View style={{ width: s, height: s }}>
      {dot(s * 0.08)}
      {dot(s * 0.42)}
      {dot(s * 0.76)}
    </View>
  );
}

export function PlusIcon({ color, size = 20 }: IconProps) {
  const s = size;
  return (
    <View style={{ width: s, height: s, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          position: 'absolute',
          width: s * 0.75,
          height: s * 0.12,
          borderRadius: s * 0.06,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: s * 0.12,
          height: s * 0.75,
          borderRadius: s * 0.06,
          backgroundColor: color,
        }}
      />
    </View>
  );
}
